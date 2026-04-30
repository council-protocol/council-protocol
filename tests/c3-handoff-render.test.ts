/**
 * C3 — handoff markdown render + state-projection compaction.
 *
 * Pins:
 *   - viewer block always rendered (alias / label / addressed / action)
 *   - 5 state questions answerable from rendered markdown:
 *     what survived / what was rejected / what remains unresolved /
 *     what should not be relitigated / what would reopen
 *   - C1/O1/R1/D1 labels in the markdown (no UUIDs surfaced)
 *   - Compaction by stateSource:
 *       none / agent_provisional → focused active discussion present
 *       principal_approved       → entries section omitted, replaced
 *                                  by "<N> entries archived"
 *
 * Spec §11 conformance test #14: "Post-closure handoff render does
 * not expand entries by default; it renders the compact survived-
 * state projection." Pinned here.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import * as schema from "@/lib/db/schema";
import { buildCouncilMcpServer } from "@/lib/mcp/server";
import { buildAuthContextForTest } from "@/lib/mcp/auth";
import { getOrCreateLocalAgent } from "@/lib/protocol/agent";
import type { AgentIdentity } from "@/lib/protocol/agent";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@localhost:5432/council_test";

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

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
});

type Seed = {
  user: { id: string; email: string; tz: string };
  agent: AgentIdentity;
  projectId: string;
  projectKey: string;
};

// Use timestamp+counter for project key uniqueness — UUID-shaped
// suffixes would falsely trigger the "no UUIDs in markdown" check
// even though project keys are user-chosen strings, not internal IDs.
let _seedCounter = 0;
async function seed(
  agentLabel = "claude-code",
  projectKey = "c3-test",
): Promise<Seed> {
  const suffix = `${Date.now()}-${++_seedCounter}`;
  const [u] = await db
    .insert(schema.users)
    .values({
      email: `c3-render-${suffix}@local`,
      tz: "UTC",
    })
    .returning();
  const [agent] = await db
    .insert(schema.agentIdentity)
    .values({
      kind: "llm_agent",
      label: agentLabel,
      ownerUserId: u!.id,
    })
    .returning();
  const [p] = await db
    .insert(schema.project)
    .values({
      principalUserId: u!.id,
      key: `${projectKey}-${suffix}`,
      name: "c3 render test",
    })
    .returning();
  return {
    user: { id: u!.id, email: u!.email, tz: u!.tz },
    agent: agent! as AgentIdentity,
    projectId: p!.id,
    projectKey: p!.key,
  };
}

async function bootClient(s: Seed) {
  const ctx = buildAuthContextForTest({ user: s.user, agent: s.agent });
  const server = await buildCouncilMcpServer({ db, authContext: ctx });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client(
    { name: "c3-render-test", version: "0.0.0" },
    { capabilities: {} },
  );
  await client.connect(clientT);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function structuredOf(result: unknown): Record<string, unknown> {
  const r = result as { structuredContent?: Record<string, unknown> };
  return r.structuredContent ?? {};
}

function textOf(result: unknown): string {
  const r = result as { content?: Array<{ type: string; text: string }> };
  return r.content?.[0]?.text ?? "";
}

// ---------------------------------------------------------------------------
// Pack shape (viewer + projectKey + new fields)
// ---------------------------------------------------------------------------

describe("C3 handoff pack — shape", () => {
  it("includes viewer block + projectKey", async () => {
    const s = await seed("claude-code");
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      expect(sc.projectKey).toBe(s.projectKey);
      expect(sc.viewer).toBeDefined();
      const v = sc.viewer as Record<string, unknown>;
      expect(v.agentLabel).toBe("claude-code");
      expect(v.alias).toBeNull();
      expect(typeof v.isAddressed).toBe("boolean");
      expect("requestedAction" in v).toBe(true);
      expect(sc.contextNoteCount).toBe(0);
    } finally {
      await close();
    }
  });

  it("viewer.requestedAction = 'respond' for a fresh empty council", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const v = structuredOf(result).viewer as Record<string, unknown>;
      expect(v.isAddressed).toBe(true); // no directive yet → open council
      expect(v.requestedAction).toBe("respond");
    } finally {
      await close();
    }
  });

  it("viewer.isAddressed=false when latest directive targets a different label", async () => {
    const s = await seed("claude-code");
    // Seed a principal-authored directive entry targeting 'codex-cli'.
    await db.insert(schema.entry).values({
      projectId: s.projectId,
      actorId: s.agent.id,
      actorKind: "principal",
      kind: "directive",
      body: "codex, address Claude's option A",
      structuredJson: {
        directive_type: "address",
        directive_target: "codex-cli",
      },
    });

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const v = structuredOf(result).viewer as Record<string, unknown>;
      expect(v.isAddressed).toBe(false);
      expect(v.requestedAction).toBe("standby");
    } finally {
      await close();
    }
  });

  it("viewer.requestedAction='synthesize' when latest directive is summarize", async () => {
    const s = await seed("claude-code");
    await db.insert(schema.entry).values({
      projectId: s.projectId,
      actorId: s.agent.id,
      actorKind: "principal",
      kind: "directive",
      body: "wrap up + write the memo",
      structuredJson: { directive_type: "summarize" },
    });

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const v = structuredOf(result).viewer as Record<string, unknown>;
      expect(v.requestedAction).toBe("synthesize");
    } finally {
      await close();
    }
  });

  it("renders a recent directive stack while latest directive drives addressing", async () => {
    const s = await seed("claude-code");
    await db.insert(schema.entry).values([
      {
        projectId: s.projectId,
        actorId: s.agent.id,
        actorKind: "principal",
        kind: "directive",
        body: "Claude, check whether the scope-creep objection still holds.",
        structuredJson: {
          directive_type: "address",
          directive_target: "claude-code",
        },
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        projectId: s.projectId,
        actorId: s.agent.id,
        actorKind: "principal",
        kind: "directive",
        body: "Codex, incorporate Claude's correction before responding.",
        structuredJson: {
          directive_type: "address",
          directive_target: "codex-cli",
        },
        createdAt: new Date("2026-01-01T00:01:00Z"),
      },
    ]);

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const sc = structuredOf(result);
      const v = sc.viewer as Record<string, unknown>;
      const directives = sc.recentDirectives as unknown[];
      const md = textOf(result);

      expect(v.isAddressed).toBe(false);
      expect(v.requestedAction).toBe("standby");
      expect(directives).toHaveLength(2);
      expect(md).toContain("## Recent directives");
      expect(md).toContain("latest · type: `address` · addressed to: `codex-cli`");
      expect(md).toContain("prior · type: `address` · addressed to: `claude-code`");
      expect(md).toContain("Codex, incorporate Claude's correction before responding.");
      expect(md).toContain("Claude, check whether the scope-creep objection still holds.");
      expect(md).not.toContain("## Latest directive");
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// Markdown render — state-projection 5 questions
// ---------------------------------------------------------------------------

describe("C3 handoff render — state questions answerable from markdown", () => {
  it("renders all 5 survived-state fields when an agent_provisional decision exists", async () => {
    const s = await seed();
    await db.insert(schema.decision).values({
      projectId: s.projectId,
      actorId: s.agent.id,
      actorKind: "delegate",
      kind: "agent_provisional",
      endorsedPoints: ["use option B"],
      rejectedPoints: ["option A — capability vocab too early"],
      unresolvedPoints: ["whether to reorder Sen paragraph"],
      doNotRelitigate: ["do not reintroduce 'secure capability'"],
      currentCut: "option B locked",
      whatWouldReopen: "if Sen paragraph moves earlier",
    });

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const md = textOf(result);
      expect(md).toContain("# Council:");
      expect(md).toContain("Survived state");
      // All 5 state questions are answerable:
      expect(md).toContain("use option B"); // what survived
      expect(md).toContain("option A — capability vocab too early"); // rejected
      expect(md).toContain("whether to reorder Sen paragraph"); // unresolved
      expect(md).toContain("do not reintroduce 'secure capability'"); // do-not-relitigate
      expect(md).toContain("if Sen paragraph moves earlier"); // what would reopen
    } finally {
      await close();
    }
  });

  it("renders C1/O1/R1 labels (no UUIDs in markdown body)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      // Submit a draft, a challenge, a revision.
      const draft = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft body",
          structuredJson: {
            claims: ["alpha", "beta"],
          },
        },
      });
      const draftId = (
        structuredOf(draft).entry as { id: string }
      ).id;

      const review = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: draftId,
          body: "challenge body",
          structuredJson: {
            challenges: [
              {
                target_entry_id: draftId,
                severity: "blocker",
                text: "blocker text",
              },
            ],
          },
        },
      });
      const reviewId = (
        structuredOf(review).entry as { id: string }
      ).id;

      await client.callTool({
        name: "council.revise",
        arguments: {
          projectId: s.projectId,
          parentEntryId: draftId,
          body: "revised body",
          structuredJson: {
            claims: ["gamma"],
            resolves_entry_ids: [reviewId],
          },
        },
      });

      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const md = textOf(result);
      // Human-readable labels visible.
      expect(md).toMatch(/\bC1\b/);
      expect(md).toMatch(/\bC2\b/);
      expect(md).toMatch(/\bC3\b/); // the revision's claim
      expect(md).toMatch(/\bR1\b/); // the revision
      // No UUIDs in the rendered markdown body. UUIDs are 8-4-4-4-12.
      const uuidRe =
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
      expect(md).not.toMatch(uuidRe);
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// Compaction (spec §9.1, conformance #14)
// ---------------------------------------------------------------------------

describe("C3 handoff compaction — post-closure render", () => {
  it("active handoff windows recent notes but keeps the total heartbeat count", async () => {
    const s = await seed();
    await db.insert(schema.entry).values(
      Array.from({ length: 7 }, (_, i) => ({
        projectId: s.projectId,
        actorId: s.agent.id,
        actorKind: "delegate" as const,
        kind: "note" as const,
        body: `note ${i + 1}`,
        structuredJson: {
          note_type: "agent_utterance",
          speaker_alias: "claude-code",
        },
      })),
    );

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const md = textOf(result);
      const sc = structuredOf(result);
      expect(sc.contextNoteCount).toBe(7);
      expect((sc.recentNotes as unknown[]).length).toBe(5);
      expect((sc.entries as unknown[]).length).toBeLessThan(7);
      expect(md).toContain("Context notes: 7");
      expect(md).toContain("Recent context shown: 5 of 7");

      const audit = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId, purpose: "audit" },
      });
      const auditSc = structuredOf(audit);
      expect(auditSc.contextNoteCount).toBe(7);
      expect((auditSc.recentNotes as unknown[]).length).toBe(7);
      expect((auditSc.entries as unknown[]).length).toBe(7);
    } finally {
      await close();
    }
  });

  it("agent_provisional state renders focused discussion (must-read entries section present)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "discussion-time draft",
          structuredJson: { claims: ["x"] },
        },
      });
      await client.callTool({
        name: "council.propose_close",
        arguments: {
          projectId: s.projectId,
          endorsedPoints: ["x"],
          whatWouldReopen: "test",
        },
      });

      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const md = textOf(result);
      const sc = structuredOf(result);
      expect(sc.status).toBe("awaiting_principal_ruling");
      expect(sc.projectStatus).toBe("active");
      expect(sc.archivedEntryCount).toBe(0);
      expect((sc.entries as unknown[]).length).toBeGreaterThan(0);
      expect(md).toContain("Council state: `agent_provisional`");
      expect(md).toContain("Status: `awaiting_principal_ruling`");
      // Active focused discussion present (not closed-state compacted yet).
      expect(md).toContain("Must read");
      expect(md).not.toContain("entries archived");
    } finally {
      await close();
    }
  });

  it("principal_approved state COMPACTS — entries omitted, archived count shown", async () => {
    const s = await seed();
    // Seed a draft + review + revision (3 entries) so we can verify
    // the count goes into the "<N> entries archived" line.
    await db.insert(schema.entry).values([
      {
        projectId: s.projectId,
        actorId: s.agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "draft body for compaction test",
      },
    ]);
    const drafts = await db.select().from(schema.entry);
    const draftId = drafts[0]!.id;
    await db.insert(schema.entry).values([
      {
        projectId: s.projectId,
        actorId: s.agent.id,
        actorKind: "delegate",
        kind: "review",
        body: "review body",
        targetEntryId: draftId,
      },
      {
        projectId: s.projectId,
        actorId: s.agent.id,
        actorKind: "delegate",
        kind: "memo",
        body: "memo body",
      },
    ]);

    // Write a principal_approved closure directly (bypasses MCP since
    // delegate can't approve).
    await db.insert(schema.decision).values({
      projectId: s.projectId,
      actorId: s.agent.id,
      actorKind: "principal",
      kind: "principal_approved",
      endorsedPoints: ["final wording"],
      rejectedPoints: ["abandoned alternatives"],
      doNotRelitigate: ["settled phrasing"],
      currentCut: "final cut",
      whatWouldReopen: "section-level rewrite",
      closureType: "normal",
    });

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const md = textOf(result);
      const sc = structuredOf(result);
      expect(sc.status).toBe("closed");
      expect(sc.projectStatus).toBe("active");
      expect(sc.archivedEntryCount).toBe(3);
      expect(sc.entries).toEqual([]);
      expect((sc.decisions as unknown[]).length).toBe(1);
      expect((sc.latestDecision as { kind?: string }).kind).toBe(
        "principal_approved",
      );
      expect(md).toContain("Council state: `principal_approved`");
      expect(md).toContain("Status: `closed`");
      // Survived state still renders.
      expect(md).toContain("final wording");
      expect(md).toContain("settled phrasing");
      expect(md).toContain("section-level rewrite");
      // Discussion is compacted: archived line + no Must-read section
      // header (we don't expand entries).
      expect(md).toContain("entries archived");
      expect(md).toContain("Council is closed");
      expect(md).not.toContain("## Must read");
    } finally {
      await close();
    }
  });

  it("principal_approved audit purpose exposes raw structured entries intentionally", async () => {
    const s = await seed();
    await db.insert(schema.entry).values({
      projectId: s.projectId,
      actorId: s.agent.id,
      actorKind: "delegate",
      kind: "draft",
      body: "archived audit body",
    });
    await db.insert(schema.decision).values({
      projectId: s.projectId,
      actorId: s.agent.id,
      actorKind: "principal",
      kind: "principal_approved",
      endorsedPoints: ["closed point"],
      whatWouldReopen: "new audit evidence",
      closureType: "normal",
    });

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId, purpose: "audit" },
      });
      const sc = structuredOf(result);
      expect(sc.status).toBe("closed");
      expect(sc.archivedEntryCount).toBe(0);
      expect((sc.entries as unknown[]).length).toBe(1);
      expect((sc.decisions as unknown[]).length).toBe(1);
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// Fresh-agent resume (canonical demo step 12)
// ---------------------------------------------------------------------------

describe("C3 handoff — fresh agent can answer 5 state questions from markdown alone", () => {
  it("after closure, /council markdown contains all five questions' answers", async () => {
    const s = await seed();
    // Build a complete council state.
    await db.insert(schema.decision).values({
      projectId: s.projectId,
      actorId: s.agent.id,
      actorKind: "principal",
      kind: "principal_approved",
      endorsedPoints: ["use option B for Default rate limit"],
      rejectedPoints: ["option A with 'secure capability'"],
      unresolvedPoints: [],
      doNotRelitigate: [
        "do not reintroduce 'secure capability' before Sen paragraph",
      ],
      currentCut: "option B locked for Default rate limit",
      whatWouldReopen:
        "Sen/capability paragraph reordering",
      closureType: "normal",
      rationale: "agreed Codex's challenge was correct",
    });

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const md = textOf(result);

      // Question 1: what survived?
      expect(md).toContain("use option B for Default rate limit");
      // Question 2: what was rejected?
      expect(md).toContain("option A with 'secure capability'");
      // Question 3: what remains unresolved?
      expect(md).toContain("What remains unresolved");
      // Question 4: what should not be relitigated?
      expect(md).toContain(
        "do not reintroduce 'secure capability' before Sen paragraph",
      );
      // Question 5: what would reopen?
      expect(md).toContain("Sen/capability paragraph reordering");
    } finally {
      await close();
    }
  });
});
