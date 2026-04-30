/**
 * C4 — command handler dispatch.
 *
 * Each test:
 *   1. Sets COUNCIL_STATE_DIR to a temp dir so handler reads/writes
 *      from that dir instead of ~/.council/.
 *   2. Truncates the test DB.
 *   3. Seeds a principal user.
 *   4. Calls handleCommand directly with a parsed command.
 *
 * Pins per-command behavior:
 *   - status: returns markdown; no-active message when pointer is empty
 *   - start: creates project + writes diverge directive + updates pointer
 *   - directive: principal-only write (DB CHECK enforced)
 *   - respond: returns prompt only (no DB write)
 *   - memo: returns prompt only
 *   - alias: writes alias file; rejects if no windowId
 *   - end: refuses on empty council; otherwise writes principal-approved closure
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import {
  handleCommand,
  type HandlerInput,
  slugifyTopic,
} from "@/lib/web/command-handler";
import {
  readCurrentProjectId,
  writeCurrentProjectId,
  readAliasMap,
} from "@/lib/web/state-files";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@localhost:5432/council_test";

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let stateDir: string;

beforeAll(() => {
  pool = new Pool({ connectionString: TEST_DATABASE_URL });
  db = drizzle(pool, { schema });
});

afterAll(async () => {
  await pool.end();
});

async function truncateAll() {
  await pool.query(`
    TRUNCATE decision, entry, project, agent_identity, users
    RESTART IDENTITY CASCADE
  `);
}

beforeEach(async () => {
  await truncateAll();
  stateDir = mkdtempSync(join(tmpdir(), "council-handler-"));
  process.env.COUNCIL_STATE_DIR = stateDir;
});

afterEach(() => {
  delete process.env.COUNCIL_STATE_DIR;
  rmSync(stateDir, { recursive: true, force: true });
});

async function seedPrincipal() {
  const [u] = await db
    .insert(schema.users)
    .values({
      email: `c4-${Date.now()}-${Math.random()}@local`,
      tz: "UTC",
    })
    .returning();
  return { id: u!.id, email: u!.email, tz: u!.tz };
}

function input(
  parsed: HandlerInput["parsed"],
  principal: HandlerInput["principal"],
  overrides: Partial<HandlerInput> = {},
): HandlerInput {
  return {
    db,
    parsed,
    principal,
    windowId: null,
    alias: null,
    agentLabel: "claude-code",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

describe("C4 handler — /council (status)", () => {
  it("returns no-active markdown when pointer is empty", async () => {
    const principal = await seedPrincipal();
    const r = await handleCommand(input({ kind: "status" }, principal));
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "status") {
      expect(r.markdown).toContain("No active council");
      expect(r.projectKey).toBeNull();
    }
  });

  it("returns handoff markdown for the active project", async () => {
    const principal = await seedPrincipal();
    // Create a project and write the pointer.
    const [p] = await db
      .insert(schema.project)
      .values({
        principalUserId: principal.id,
        key: "c4-status-test",
        name: "C4 status test",
      })
      .returning();
    writeCurrentProjectId(p!.id);

    const r = await handleCommand(input({ kind: "status" }, principal));
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "status") {
      expect(r.markdown).toContain("Council: c4-status-test");
      expect(r.projectKey).toBe("c4-status-test");
    }
  });

  it("renders the calling window's alias + agentLabel via viewerOverride", async () => {
    // Reproduces the C4 review #3 fix. The principal context is what
    // /api/command runs under, but the handoff render must reflect
    // the agent window that actually sent the request, not the
    // principal's hybrid agent.
    const principal = await seedPrincipal();
    const [p] = await db
      .insert(schema.project)
      .values({
        principalUserId: principal.id,
        key: "c4-status-viewer",
        name: "C4 status viewer",
      })
      .returning();
    writeCurrentProjectId(p!.id);

    // Write an alias for the calling window so the render shows it.
    const { setAlias } = await import("@/lib/web/state-files");
    setAlias("/dev/pts/7", "codex-window");

    const r = await handleCommand(
      input({ kind: "status" }, principal, {
        windowId: "/dev/pts/7",
        alias: "codex-window",
        agentLabel: "codex-cli",
      }),
    );
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "status") {
      // viewer block must reflect the calling window, not the
      // principal's hybrid agent (which would render as
      // "Local Council agent").
      expect(r.markdown).toContain("**codex-window** (codex-cli)");
      expect(r.markdown).not.toContain("Local Council agent");
    }
  });
});

// ---------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------

describe("C4 handler — /council \"<topic>\" (start)", () => {
  it("creates project + writes diverge directive + updates pointer", async () => {
    const principal = await seedPrincipal();
    const r = await handleCommand(
      input({ kind: "start", topic: "default rate limit policy" }, principal),
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.kind !== "session_started") throw new Error("expected session_started");
    expect(r.projectKey).toBe("default-rate-limit-policy");
    expect(r.nextActionPrompt).toContain("Council `default-rate-limit-policy` started");

    // Pointer updated.
    expect(readCurrentProjectId()).toBe(r.projectId);

    // One project + one diverge directive entry exist.
    const projects = await db
      .select()
      .from(schema.project)
      .where(eq(schema.project.id, r.projectId));
    expect(projects).toHaveLength(1);
    const entries = await db
      .select()
      .from(schema.entry)
      .where(eq(schema.entry.projectId, r.projectId));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.kind).toBe("directive");
    expect(entries[0]!.actorKind).toBe("principal");
    const sj = entries[0]!.structuredJson as Record<string, unknown>;
    expect(sj["directive_type"]).toBe("diverge");
  });

  it("re-running with the same topic is idempotent (no duplicate directive)", async () => {
    const principal = await seedPrincipal();
    const first = await handleCommand(
      input({ kind: "start", topic: "default rate limit" }, principal),
    );
    if (!first.ok || first.kind !== "session_started") throw new Error("first failed");

    const second = await handleCommand(
      input({ kind: "start", topic: "default rate limit" }, principal),
    );
    if (!second.ok || second.kind !== "session_started") throw new Error("second failed");
    expect(second.projectId).toBe(first.projectId);

    const entries = await db
      .select()
      .from(schema.entry)
      .where(eq(schema.entry.projectId, first.projectId));
    expect(entries).toHaveLength(1);
  });

  it("refuses a different topic when an active council is already pinned (spec §5.1)", async () => {
    const principal = await seedPrincipal();
    const first = await handleCommand(
      input({ kind: "start", topic: "first topic" }, principal),
    );
    if (!first.ok || first.kind !== "session_started") throw new Error("first failed");
    expect(readCurrentProjectId()).toBe(first.projectId);

    const second = await handleCommand(
      input({ kind: "start", topic: "second topic" }, principal),
    );
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error).toContain("An active council exists: first-topic");
      expect(second.error).toContain("/council end to finalize");
      expect(second.error).toContain("~/.council/current-project");
    }

    // No second project was created; pointer still points to the first.
    const allProjects = await db
      .select()
      .from(schema.project)
      .where(eq(schema.project.principalUserId, principal.id));
    expect(allProjects).toHaveLength(1);
    expect(readCurrentProjectId()).toBe(first.projectId);
  });

  it("allows a new topic after the active council is closed (principal_approved exists)", async () => {
    const principal = await seedPrincipal();
    const first = await handleCommand(
      input({ kind: "start", topic: "first topic" }, principal),
    );
    if (!first.ok || first.kind !== "session_started") throw new Error("first failed");

    // Simulate principal close: write a principal_approved decision
    // for the first project so it counts as closed.
    const agent = await seedAgent(principal.id);
    await db.insert(schema.decision).values({
      projectId: first.projectId,
      actorId: agent.id,
      actorKind: "principal",
      kind: "principal_approved",
      whatWouldReopen: "test",
      closureType: "normal",
    });

    const second = await handleCommand(
      input({ kind: "start", topic: "second topic" }, principal),
    );
    expect(second.ok).toBe(true);
    if (second.ok && second.kind === "session_started") {
      expect(second.projectKey).toBe("second-topic");
      expect(second.projectId).not.toBe(first.projectId);
    }
  });
});

// ---------------------------------------------------------------------------
// directive
// ---------------------------------------------------------------------------

describe("C4 handler — /council directive \"...\"", () => {
  it("writes a principal directive on the active council", async () => {
    const principal = await seedPrincipal();
    // Start a council first.
    await handleCommand(
      input({ kind: "start", topic: "test" }, principal),
    );

    const r = await handleCommand(
      input(
        {
          kind: "directive",
          body: "stop adding options; converge on B",
        },
        principal,
      ),
    );
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "directive_written") {
      expect(r.nextActionPrompt).toContain("converge on B");
      expect(r.nextActionPrompt).toContain("Scope: all participants.");
      expect(r.nextActionPrompt).not.toContain("the addressed agent");
    }

    // Verify the directive entry exists with actorKind=principal.
    const projectId = readCurrentProjectId()!;
    const entries = await db
      .select()
      .from(schema.entry)
      .where(eq(schema.entry.projectId, projectId));
    const directives = entries.filter((e) => e.kind === "directive");
    expect(directives).toHaveLength(2); // start's diverge + this one
    const latest = directives.find(
      (e) => e.body.includes("converge on B"),
    )!;
    expect(latest.actorKind).toBe("principal");
  });

  it("refuses when no active council", async () => {
    const principal = await seedPrincipal();
    const r = await handleCommand(
      input(
        { kind: "directive", body: "anything" },
        principal,
      ),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/no active council/);
    }
  });
});

// ---------------------------------------------------------------------------
// respond / memo (no DB writes; just prompts)
// ---------------------------------------------------------------------------

describe("C4 handler — /council respond", () => {
  it("returns next-action prompt without writing entries", async () => {
    const principal = await seedPrincipal();
    await handleCommand(
      input({ kind: "start", topic: "x" }, principal),
    );

    const before = await db.select().from(schema.entry);
    const r = await handleCommand(
      input({ kind: "respond" }, principal),
    );
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "agent_action") {
      expect(r.nextActionPrompt).toContain("council.respond");
      expect(r.nextActionPrompt).toContain("review/import objections");
      expect(r.nextActionPrompt).toContain("Use `council.respond` instead");
      expect(r.nextActionPrompt).toContain("that entry is your on-record reply");
      expect(r.nextActionPrompt).toContain("Do not also write an");
      expect(r.nextActionPrompt).toContain("`agent_utterance` note");
      expect(r.nextActionPrompt).toContain("keep tool arguments compact");
      expect(r.nextActionPrompt).toContain("not the full prose");
    }
    const after = await db.select().from(schema.entry);
    expect(after.length).toBe(before.length);
  });
});

describe("C4 handler — /council memo", () => {
  it("returns memo synthesis prompt directing the agent to council.memo", async () => {
    const principal = await seedPrincipal();
    await handleCommand(
      input({ kind: "start", topic: "x" }, principal),
    );

    const r = await handleCommand(
      input({ kind: "memo" }, principal),
    );
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "agent_action") {
      // C4 follow-up: prompt must point at the council.memo MCP tool,
      // not at a generic "entries surface."
      expect(r.nextActionPrompt).toContain("council.memo");
      expect(r.nextActionPrompt).toContain("claims");
    }
    const decisions = await db.select().from(schema.decision);
    expect(decisions).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// note
// ---------------------------------------------------------------------------

describe("C4 handler — /council note \"...\"", () => {
  it("writes a kind=note entry directly with actorKind=principal", async () => {
    const principal = await seedPrincipal();
    const start = await handleCommand(
      input({ kind: "start", topic: "note test" }, principal),
    );
    if (!start.ok || start.kind !== "session_started") {
      throw new Error("start failed");
    }

    const r = await handleCommand(
      input(
        { kind: "note", body: "X is the key constraint" },
        principal,
        { alias: "elsa" },
      ),
    );
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "note_recorded") {
      expect(r.markdown).toContain("X is the key constraint");
      expect(r.entryId).toMatch(/^[0-9a-f-]{36}$/i);
    }

    const entries = await db
      .select()
      .from(schema.entry)
      .where(eq(schema.entry.projectId, start.projectId));
    const notes = entries.filter((e) => e.kind === "note");
    expect(notes).toHaveLength(1);
    expect(notes[0]!.actorKind).toBe("principal");
    expect(notes[0]!.body).toBe("X is the key constraint");
    const sj = notes[0]!.structuredJson as Record<string, unknown>;
    expect(sj["note_type"]).toBe("principal_context");
    expect(sj["context_share"]).toBe(true);
    expect(sj["speaker_alias"]).toBe("elsa");
  });

  it("refuses /council note when no active council", async () => {
    const principal = await seedPrincipal();
    const r = await handleCommand(
      input({ kind: "note", body: "anything" }, principal),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no active council/);
  });
});

// ---------------------------------------------------------------------------
// alias
// ---------------------------------------------------------------------------

describe("C4 handler — /council alias <name>", () => {
  it("writes the alias to ~/.council/aliases.json", async () => {
    const principal = await seedPrincipal();
    const r = await handleCommand(
      input(
        { kind: "alias", name: "claude-1" },
        principal,
        { windowId: "/dev/pts/3" },
      ),
    );
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "alias_set") {
      expect(r.alias).toBe("claude-1");
      expect(r.windowId).toBe("/dev/pts/3");
    }
    const map = readAliasMap();
    expect(map["/dev/pts/3"]).toBe("claude-1");
  });

  it("does not create any project or decision", async () => {
    const principal = await seedPrincipal();
    await handleCommand(
      input(
        { kind: "alias", name: "claude-1" },
        principal,
        { windowId: "wt-abc" },
      ),
    );
    const projects = await db.select().from(schema.project);
    const entries = await db.select().from(schema.entry);
    const decisions = await db.select().from(schema.decision);
    expect(projects).toHaveLength(0);
    expect(entries).toHaveLength(0);
    expect(decisions).toHaveLength(0);
  });

  it("refuses when windowId is null", async () => {
    const principal = await seedPrincipal();
    const r = await handleCommand(
      input({ kind: "alias", name: "claude-1" }, principal),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/window id/);
    }
  });
});

// ---------------------------------------------------------------------------
// end
// ---------------------------------------------------------------------------

describe("C4 handler — /council end", () => {
  it("refuses on an empty council with the spec-fixed message", async () => {
    const principal = await seedPrincipal();
    await handleCommand(
      input({ kind: "start", topic: "empty council" }, principal),
    );
    // Only the diverge directive exists; no substantive entries.

    const r = await handleCommand(input({ kind: "end" }, principal));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("No council state to close yet");
      expect(r.error).toContain("/council respond");
    }
  });

  it("writes principal_approved directly + clears the pointer when there are substantive entries (spec §5.6 revised)", async () => {
    const principal = await seedPrincipal();
    const start = await handleCommand(
      input({ kind: "start", topic: "active" }, principal),
    );
    if (!start.ok || start.kind !== "session_started") throw new Error("start failed");

    // Manually insert a draft so the council is non-empty.
    const agent = await seedAgent(principal.id);
    await db
      .insert(schema.entry)
      .values({
        projectId: start.projectId,
        actorId: agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "first draft",
        structuredJson: { claims: ["a"] },
      });

    // Optional agent_provisional decision the prefill should pull
    // from. /council end should adopt these endorsedPoints + the
    // what-would-reopen string verbatim.
    await db.insert(schema.decision).values({
      projectId: start.projectId,
      actorId: agent.id,
      actorKind: "delegate",
      kind: "agent_provisional",
      whatWouldReopen: "if metric X regresses",
      endorsedPoints: ["adopt option B"],
      doNotRelitigate: ["option A capability vocab"],
    });

    const r = await handleCommand(
      input({ kind: "end", note: "principal rationale recorded" }, principal),
    );
    expect(r.ok).toBe(true);
    if (r.ok && r.kind === "ended") {
      expect(r.projectKey).toBe("active");
      expect(r.markdown).toContain("Council `active` closed");
      expect(r.markdown).toContain("adopt option B");
      expect(r.markdown).toContain("principal rationale recorded");
      expect(r.markdown).toContain("Memo saved:");
      expect(r.markdown).toContain("Fresh handoff is compacted");
      expect(r.decisionId).toMatch(
        /^[0-9a-f-]{36}$/i,
      );
    }

    // principal_approved row exists with prefilled fields + note as
    // rationale.
    const decisions = await db
      .select()
      .from(schema.decision)
      .where(eq(schema.decision.projectId, start.projectId));
    const closed = decisions.find((d) => d.kind === "principal_approved");
    expect(closed).toBeDefined();
    expect(closed!.actorKind).toBe("principal");
    expect(closed!.closureType).toBe("normal");
    expect(closed!.endorsedPoints).toEqual(["adopt option B"]);
    expect(closed!.doNotRelitigate).toEqual(["option A capability vocab"]);
    expect(closed!.whatWouldReopen).toBe("if metric X regresses");
    expect(closed!.rationale).toBe("principal rationale recorded");

    // Pointer cleared so the next /council "..." starts cleanly.
    expect(readCurrentProjectId()).toBeNull();
  });

  it("uses 'final_no_reopen' when no agent_provisional exists", async () => {
    const principal = await seedPrincipal();
    const start = await handleCommand(
      input({ kind: "start", topic: "no provisional" }, principal),
    );
    if (!start.ok || start.kind !== "session_started") throw new Error("start failed");

    // One draft so the council isn't empty.
    await db.insert(schema.entry).values({
      projectId: start.projectId,
      actorId: (await seedAgent(principal.id)).id,
      actorKind: "delegate",
      kind: "draft",
      body: "x",
      structuredJson: { claims: ["x"] },
    });

    const r = await handleCommand(input({ kind: "end" }, principal));
    expect(r.ok).toBe(true);
    const decisions = await db
      .select()
      .from(schema.decision)
      .where(eq(schema.decision.projectId, start.projectId));
    const closed = decisions.find((d) => d.kind === "principal_approved");
    expect(closed!.whatWouldReopen).toBe("final_no_reopen");
  });
});

// ---------------------------------------------------------------------------
// slugifyTopic
// ---------------------------------------------------------------------------

describe("C4 handler — slugifyTopic", () => {
  it("kebabs ascii", () => {
    expect(slugifyTopic("Default Rate Limit Policy")).toBe(
      "default-rate-limit-policy",
    );
  });

  it("trims length to 60 chars", () => {
    expect(
      slugifyTopic(
        "this is a really really really really really long topic that exceeds the cap",
      ).length,
    ).toBeLessThanOrEqual(60);
  });

  it("falls back to council-<timestamp> when input has no ascii", () => {
    expect(slugifyTopic("???")).toMatch(/^council-/);
  });
});

// helpers

async function seedAgent(userId: string) {
  const [agent] = await db
    .insert(schema.agentIdentity)
    .values({
      kind: "llm_agent",
      label: `c4-agent-${Date.now()}-${Math.random()}`,
      ownerUserId: userId,
    })
    .returning();
  return agent!;
}
