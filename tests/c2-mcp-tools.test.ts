/**
 * C2 — public Council MCP tool behavior.
 *
 * Tests each public tool end-to-end through an in-memory MCP client.
 * Covers happy path + per-tool error envelope:
 *
 *   council.handoff       — read state; cross-principal → not_found
 *   council.respond       — claims required; structuredJson stamped
 *   council.challenge     — challenges + target_entry_id required
 *   council.revise        — claims + resolves_entry_ids required
 *   council.memo          — claims required; never mutates decisions
 *   council.propose_close — whatWouldReopen required; closure_type
 *                            cannot be set on agent_provisional
 *   council.end           — principal-requested normal closure bridge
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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import * as schema from "@/lib/db/schema";
import { buildCouncilMcpServer } from "@/lib/mcp/server";
import { buildAuthContextForTest } from "@/lib/mcp/auth";
import { getOrCreateLocalAgent } from "@/lib/protocol/agent";
import type { AgentIdentity } from "@/lib/protocol/agent";
import {
  readCurrentProjectId,
  writeCurrentProjectId,
} from "@/lib/web/state-files";
import { eq } from "drizzle-orm";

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
  stateDir = mkdtempSync(join(tmpdir(), "council-c2-tools-"));
  process.env.COUNCIL_STATE_DIR = stateDir;
});

afterEach(() => {
  delete process.env.COUNCIL_STATE_DIR;
  if (stateDir) rmSync(stateDir, { recursive: true, force: true });
});

type Seed = {
  user: { id: string; email: string; tz: string };
  agent: AgentIdentity;
  projectId: string;
};

async function seed(): Promise<Seed> {
  const [u] = await db
    .insert(schema.users)
    .values({
      email: `c2-tools-${crypto.randomUUID()}@local`,
      tz: "UTC",
    })
    .returning();
  const agent = await getOrCreateLocalAgent(db, u!.id);
  const [p] = await db
    .insert(schema.project)
    .values({
      principalUserId: u!.id,
      key: `c2-${crypto.randomUUID()}`,
      name: "c2 test council",
    })
    .returning();
  return {
    user: { id: u!.id, email: u!.email, tz: u!.tz },
    agent,
    projectId: p!.id,
  };
}

async function bootClient(seed: Seed) {
  const ctx = buildAuthContextForTest({ user: seed.user, agent: seed.agent });
  const server = await buildCouncilMcpServer({ db, authContext: ctx });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client(
    { name: "c2-tools-test", version: "0.0.0" },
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

// ---------------------------------------------------------------------------
// council.handoff
// ---------------------------------------------------------------------------

describe("council.handoff", () => {
  it("uses ~/.council/current-project when projectId is omitted", async () => {
    const s = await seed();
    writeCurrentProjectId(s.projectId);
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: {},
      });
      const sc = structuredOf(result);
      expect(sc.projectId).toBe(s.projectId);
    } finally {
      await close();
    }
  });

  it("returns the empty-project shape for a fresh council", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      expect(sc.projectId).toBe(s.projectId);
      expect(sc.stateSource).toBe("none");
      expect(sc.entries).toEqual([]);
      expect(sc.decisions).toEqual([]);
      expect(sc.latestDecision).toBeNull();
      const md = (
        result as { content: Array<{ type: string; text: string }> }
      ).content.find((c) => c.type === "text")?.text ?? "";
      expect(md).toContain("## On-record mirror");
      expect(md).toContain("Context notes: 0");
      expect(md).toContain("Last note: (none yet)");
    } finally {
      await close();
    }
  });

  it("cross-principal projectId returns not_found (privacy)", async () => {
    const s = await seed();
    // Seed a second user with their own project; first user must NOT
    // see it.
    const [otherUser] = await db
      .insert(schema.users)
      .values({ email: `other-${crypto.randomUUID()}@local`, tz: "UTC" })
      .returning();
    const [otherProject] = await db
      .insert(schema.project)
      .values({
        principalUserId: otherUser!.id,
        key: "other",
        name: "other",
      })
      .returning();

    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: otherProject!.id },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("not_found");
    } finally {
      await close();
    }
  });

  it("rejects invalid purpose enum value", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId, purpose: "bogus" },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// council.respond
// ---------------------------------------------------------------------------

describe("council.respond", () => {
  it("writes to ~/.council/current-project when projectId is omitted", async () => {
    const s = await seed();
    writeCurrentProjectId(s.projectId);
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.respond",
        arguments: {
          body: "active project response",
          structuredJson: { claims: ["active pointer works"] },
        },
      });
      const entry = structuredOf(result).entry as { projectId: string };
      expect(entry.projectId).toBe(s.projectId);
    } finally {
      await close();
    }
  });

  it("writes a draft entry with claims-stamped structuredJson", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "I propose 3 options for the opening sentence.",
          structuredJson: {
            claims: [
              "the original feels abrupt",
              "B preserves the normal-distribution transition",
              "do not introduce capability vocabulary early",
            ],
            phase: "diverge",
          },
        },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      const entry = sc.entry as { kind: string; structuredJson: { claims: string[] } };
      expect(entry.kind).toBe("draft");
      expect(entry.structuredJson.claims).toHaveLength(3);
    } finally {
      await close();
    }
  });

  it("rejects when claims is missing or empty (respond is not free chat)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "free-form chat without claims",
          structuredJson: {},
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect((sc.message as string)).toMatch(/claims/);
    } finally {
      await close();
    }
  });

  it("rejects empty body", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "",
          structuredJson: { claims: ["x"] },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// council.challenge
// ---------------------------------------------------------------------------

describe("council.challenge", () => {
  it("writes a review entry with valid challenges array", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      // First respond to create a target.
      const respondResult = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft to challenge",
          structuredJson: { claims: ["one"] },
        },
      });
      const targetId = (
        structuredOf(respondResult).entry as { id: string }
      ).id;

      const result = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: targetId,
          body: "Option A introduces capability vocab too early.",
          structuredJson: {
            agreement: "partial",
            challenges: [
              {
                target_entry_id: targetId,
                severity: "medium",
                text: "capability-vocab-too-early",
                proposed_resolution: "use option B",
              },
            ],
          },
        },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      const entry = sc.entry as { kind: string; targetEntryId: string };
      expect(entry.kind).toBe("review");
      expect(entry.targetEntryId).toBe(targetId);
    } finally {
      await close();
    }
  });

  it("rejects review with empty challenges", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const respondResult = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft",
          structuredJson: { claims: ["one"] },
        },
      });
      const targetId = (
        structuredOf(respondResult).entry as { id: string }
      ).id;

      const result = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: targetId,
          body: "no challenges",
          structuredJson: { challenges: [] },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });

  it("rejects challenge whose per-challenge target_entry_id is non-existent (verb-layer fix; substrate FK can't reach into JSONB)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const respondResult = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft",
          structuredJson: { claims: ["one"] },
        },
      });
      const targetId = (
        structuredOf(respondResult).entry as { id: string }
      ).id;

      // Top-level targetEntryId is real. Per-challenge target_entry_id
      // is a fresh UUID that doesn't exist anywhere.
      const ghostId = crypto.randomUUID();
      const result = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: targetId,
          body: "challenge with ghost reference",
          structuredJson: {
            challenges: [
              {
                target_entry_id: ghostId,
                severity: "blocker",
                text: "x",
              },
            ],
          },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toMatch(
        /structuredJson\.challenges\[0\]\.target_entry_id/,
      );
      expect(sc.message as string).toContain(ghostId);
    } finally {
      await close();
    }
  });

  it("rejects challenge whose per-challenge target_entry_id lives in a different project", async () => {
    const s = await seed();

    // Seed a second project for the same principal with one entry.
    const [otherProject] = await db
      .insert(schema.project)
      .values({
        principalUserId: s.user.id,
        key: `c2-other-${crypto.randomUUID()}`,
        name: "other project",
      })
      .returning();
    const [otherEntry] = await db
      .insert(schema.entry)
      .values({
        projectId: otherProject!.id,
        actorId: s.agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "entry in OTHER project",
      })
      .returning();

    const { client, close } = await bootClient(s);
    try {
      const respondResult = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft in primary project",
          structuredJson: { claims: ["x"] },
        },
      });
      const primaryTarget = (
        structuredOf(respondResult).entry as { id: string }
      ).id;

      const result = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: primaryTarget,
          body: "challenge pointing at another project",
          structuredJson: {
            challenges: [
              {
                target_entry_id: otherEntry!.id,
                severity: "medium",
                text: "wrong project",
              },
            ],
          },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toMatch(
        /structuredJson\.challenges\[0\]\.target_entry_id/,
      );
    } finally {
      await close();
    }
  });

  it("rejects challenge missing target_entry_id", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const respondResult = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft",
          structuredJson: { claims: ["one"] },
        },
      });
      const targetId = (
        structuredOf(respondResult).entry as { id: string }
      ).id;

      const result = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: targetId,
          body: "challenge without target",
          structuredJson: {
            challenges: [{ severity: "blocker", text: "x" }],
          },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// council.revise
// ---------------------------------------------------------------------------

describe("council.revise", () => {
  it("writes a revision with parent + resolves_entry_ids + claims", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const draft = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "original draft",
          structuredJson: { claims: ["draft claim"] },
        },
      });
      const draftId = (structuredOf(draft).entry as { id: string }).id;

      const review = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: draftId,
          body: "challenge",
          structuredJson: {
            challenges: [
              {
                target_entry_id: draftId,
                severity: "blocker",
                text: "fix it",
              },
            ],
          },
        },
      });
      const reviewId = (structuredOf(review).entry as { id: string }).id;

      const result = await client.callTool({
        name: "council.revise",
        arguments: {
          projectId: s.projectId,
          parentEntryId: draftId,
          body: "revised draft addressing the blocker",
          structuredJson: {
            claims: ["new claim addressing the challenge"],
            resolves_entry_ids: [reviewId],
          },
        },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      const entry = sc.entry as {
        kind: string;
        parentEntryId: string;
        structuredJson: { resolves_entry_ids: string[] };
      };
      expect(entry.kind).toBe("revision");
      expect(entry.parentEntryId).toBe(draftId);
      expect(entry.structuredJson.resolves_entry_ids).toContain(reviewId);
    } finally {
      await close();
    }
  });

  it("rejects revision whose resolves_entry_ids[i] is non-existent", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const draft = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft",
          structuredJson: { claims: ["x"] },
        },
      });
      const draftId = (structuredOf(draft).entry as { id: string }).id;

      const ghostId = crypto.randomUUID();
      const result = await client.callTool({
        name: "council.revise",
        arguments: {
          projectId: s.projectId,
          parentEntryId: draftId,
          body: "revision claiming to resolve a ghost review",
          structuredJson: {
            claims: ["c"],
            resolves_entry_ids: [ghostId],
          },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toMatch(
        /structuredJson\.resolves_entry_ids\[0\]/,
      );
    } finally {
      await close();
    }
  });

  it("rejects revision whose resolves_entry_ids[i] lives in a different project", async () => {
    const s = await seed();

    // Seed an OTHER project with one review entry under the same principal.
    const [otherProject] = await db
      .insert(schema.project)
      .values({
        principalUserId: s.user.id,
        key: `c2-other-rev-${crypto.randomUUID()}`,
        name: "other project for revise test",
      })
      .returning();
    const [otherDraft] = await db
      .insert(schema.entry)
      .values({
        projectId: otherProject!.id,
        actorId: s.agent.id,
        actorKind: "delegate",
        kind: "draft",
        body: "draft in other project",
      })
      .returning();
    const [otherReview] = await db
      .insert(schema.entry)
      .values({
        projectId: otherProject!.id,
        actorId: s.agent.id,
        actorKind: "delegate",
        kind: "review",
        body: "review in other project",
        targetEntryId: otherDraft!.id,
      })
      .returning();

    const { client, close } = await bootClient(s);
    try {
      const draft = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft in primary",
          structuredJson: { claims: ["x"] },
        },
      });
      const draftId = (structuredOf(draft).entry as { id: string }).id;

      const result = await client.callTool({
        name: "council.revise",
        arguments: {
          projectId: s.projectId,
          parentEntryId: draftId,
          body: "claims to resolve a review in ANOTHER project",
          structuredJson: {
            claims: ["c"],
            resolves_entry_ids: [otherReview!.id],
          },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toMatch(
        /structuredJson\.resolves_entry_ids\[0\]/,
      );
    } finally {
      await close();
    }
  });

  it("rejects revision whose resolves_entry_ids[i] points to a draft (must be review/import)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      // Two drafts in the same project. Revision tries to resolve
      // the second draft directly — semantic mismatch (a revision
      // resolves an objection, not another draft).
      const draftA = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft A",
          structuredJson: { claims: ["a"] },
        },
      });
      const draftB = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft B",
          structuredJson: { claims: ["b"] },
        },
      });
      const draftAId = (structuredOf(draftA).entry as { id: string }).id;
      const draftBId = (structuredOf(draftB).entry as { id: string }).id;

      const result = await client.callTool({
        name: "council.revise",
        arguments: {
          projectId: s.projectId,
          parentEntryId: draftAId,
          body: "revision claiming to resolve a draft",
          structuredJson: {
            claims: ["c"],
            resolves_entry_ids: [draftBId],
          },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toMatch(/must reference an entry of kind/);
    } finally {
      await close();
    }
  });

  it("rejects revision with missing resolves_entry_ids", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const draft = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "original",
          structuredJson: { claims: ["x"] },
        },
      });
      const draftId = (structuredOf(draft).entry as { id: string }).id;

      const result = await client.callTool({
        name: "council.revise",
        arguments: {
          projectId: s.projectId,
          parentEntryId: draftId,
          body: "revision without resolves",
          structuredJson: { claims: ["y"] },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// council.memo
// ---------------------------------------------------------------------------

describe("council.memo", () => {
  it("writes a memo entry with claims + structured snake_case fields", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.memo",
        arguments: {
          projectId: s.projectId,
          body: "Council so far: B-modified is the surviving cut.",
          structuredJson: {
            claims: [
              "B-modified is the surviving cut",
              "do not reopen capability vocabulary",
            ],
            surviving_points: ["B-modified is the surviving cut"],
            rejected_branches: ["option A (capability vocab too early)"],
            unresolved_objections: [],
            do_not_relitigate: ["do not reintroduce 'secure capability'"],
            current_cut: "option B locked",
            what_would_reopen: "if Sen paragraph moves earlier",
            suggested_next_step: "ask principal to /council end",
          },
        },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      const entry = sc.entry as {
        kind: string;
        actorKind: string;
        structuredJson: Record<string, unknown>;
      };
      expect(entry.kind).toBe("memo");
      expect(entry.actorKind).toBe("delegate");
      expect(entry.structuredJson["claims"]).toEqual([
        "B-modified is the surviving cut",
        "do not reopen capability vocabulary",
      ]);
      expect(entry.structuredJson["current_cut"]).toBe("option B locked");
      expect(entry.structuredJson["what_would_reopen"]).toBe(
        "if Sen paragraph moves earlier",
      );
    } finally {
      await close();
    }
  });

  it("rejects memo with missing or empty claims", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.memo",
        arguments: {
          projectId: s.projectId,
          body: "memo without claims",
          structuredJson: {},
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toMatch(/claims/);
    } finally {
      await close();
    }
  });

  it("rejects memo with empty body", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.memo",
        arguments: {
          projectId: s.projectId,
          body: "   ",
          structuredJson: { claims: ["x"] },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });

  it("never writes a decision row (memo is not closure)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const before = await db
        .select()
        .from(schema.decision)
        .where(eq(schema.decision.projectId, s.projectId));
      expect(before).toHaveLength(0);

      const result = await client.callTool({
        name: "council.memo",
        arguments: {
          projectId: s.projectId,
          body: "memo body",
          structuredJson: {
            claims: ["x"],
            // Even with closure-shaped fields, the memo path must not
            // create a decision row. Closure is principal-only via the
            // close page (C5).
            current_cut: "should not become a decision",
            what_would_reopen: "anything",
          },
        },
      });
      expect(result.isError).toBeFalsy();

      const after = await db
        .select()
        .from(schema.decision)
        .where(eq(schema.decision.projectId, s.projectId));
      expect(after).toHaveLength(0);
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// council.note
// ---------------------------------------------------------------------------

describe("council.note", () => {
  it("writes a note entry without requiring claims; auto-fills speaker_alias from the calling agent label", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.note",
        arguments: {
          projectId: s.projectId,
          body: "principal raised: X is the key constraint.",
          structuredJson: {
            note_type: "principal_context",
            // intentionally omitted speaker_alias to exercise auto-fill
          },
        },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      const entry = sc.entry as {
        kind: string;
        body: string;
        structuredJson: Record<string, unknown>;
      };
      expect(entry.kind).toBe("note");
      expect(entry.body).toContain("X is the key constraint");
      expect(entry.structuredJson["note_type"]).toBe("principal_context");
      // Auto-filled from ctx.delegateAgent.label.
      expect(entry.structuredJson["speaker_alias"]).toBe(s.agent.label);
      expect(entry.structuredJson["context_share"]).toBe(true);
      // Notes are NOT state-changing — claims must NOT be required.
      expect(entry.structuredJson).not.toHaveProperty("claims");
    } finally {
      await close();
    }
  });

  it("rejects missing note_type", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.note",
        arguments: {
          projectId: s.projectId,
          body: "no note_type here",
          structuredJson: {},
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toMatch(/note_type/);
    } finally {
      await close();
    }
  });

  it("rejects unknown note_type", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.note",
        arguments: {
          projectId: s.projectId,
          body: "bogus type",
          structuredJson: { note_type: "agent_thought" },
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });

  it("rejects empty body", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.note",
        arguments: { projectId: s.projectId, body: "  " },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });

  it("never writes a decision row (notes are not closure)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const before = await db
        .select()
        .from(schema.decision)
        .where(eq(schema.decision.projectId, s.projectId));
      expect(before).toHaveLength(0);

      await client.callTool({
        name: "council.note",
        arguments: {
          projectId: s.projectId,
          body: "ledger should never grow a decision from a note",
          structuredJson: { note_type: "agent_utterance" },
        },
      });

      const after = await db
        .select()
        .from(schema.decision)
        .where(eq(schema.decision.projectId, s.projectId));
      expect(after).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("active-council handoff windows notes by default, audit returns all notes, and markdown truncates long bodies", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      // Seed 7 notes so we exceed the default 5-note active window.
      for (let i = 0; i < 7; i++) {
        await client.callTool({
          name: "council.note",
          arguments: {
            projectId: s.projectId,
            body: `note ${i}`,
            structuredJson: {
              note_type: "principal_context",
              speaker_alias: "principal",
            },
          },
        });
      }

      // One long note — render truncates the line, body stays in row.
      const longBody = "X ".repeat(500); // ~1000 chars
      await client.callTool({
        name: "council.note",
        arguments: {
          projectId: s.projectId,
          body: longBody,
          structuredJson: {
            note_type: "agent_utterance",
            speaker_alias: "claude-code",
          },
        },
      });

      const handoff = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const sc = structuredOf(handoff);
      const recentNotes = sc.recentNotes as Array<{ body: string }>;
      expect(sc.contextNoteCount).toBe(8);
      expect(recentNotes).toHaveLength(5);
      // Full body present in the structured row.
      const longRow = recentNotes[0]!;
      expect(longRow.body.length).toBeGreaterThan(500);

      const md = (
        handoff as { content: Array<{ type: string; text: string }> }
      ).content.find((c) => c.type === "text")?.text ?? "";
      expect(md).toContain("## On-record mirror");
      expect(md).toContain("Context notes: 8");
      expect(md).toContain("Recent context shown: 5 of 8");
      expect(md).toContain("Last note: [agent] (claude-code)");
      // Only the latest short notes are present by default; older
      // notes require audit mode.
      expect(md).not.toContain("note 0");
      // Long note is truncated with ellipsis in the markdown render.
      expect(md).toContain("…");
      const longLineMatch = md.match(/\[agent\][^\n]*X X X[^\n]*…/);
      expect(longLineMatch).not.toBeNull();
      // And the rendered line is well under the raw body length.
      expect(longLineMatch![0].length).toBeLessThan(longBody.length);

      const audit = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId, purpose: "audit" },
      });
      const auditSc = structuredOf(audit);
      expect(auditSc.contextNoteCount).toBe(8);
      expect((auditSc.recentNotes as unknown[])).toHaveLength(8);
      expect((auditSc.entries as unknown[]).length).toBeGreaterThanOrEqual(8);
    } finally {
      await close();
    }
  });

  it("notes appear in handoff's recentNotes (newest first)", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      await client.callTool({
        name: "council.note",
        arguments: {
          projectId: s.projectId,
          body: "first note",
          structuredJson: {
            note_type: "principal_context",
            speaker_alias: "principal",
          },
        },
      });
      await client.callTool({
        name: "council.note",
        arguments: {
          projectId: s.projectId,
          body: "second note",
          structuredJson: {
            note_type: "agent_utterance",
            speaker_alias: "claude-code",
          },
        },
      });

      const handoff = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const sc = structuredOf(handoff);
      const recentNotes = sc.recentNotes as Array<{ body: string }>;
      expect(recentNotes).toHaveLength(2);
      expect(recentNotes[0]!.body).toBe("second note");
      expect(recentNotes[1]!.body).toBe("first note");

      // Markdown surfaces the dedicated section.
      const md = (
        handoff as { content: Array<{ type: string; text: string }> }
      ).content.find((c) => c.type === "text")?.text ?? "";
      expect(md).toContain("## On-record mirror");
      expect(md).toContain("Context notes: 2");
      expect(md).toContain("Last note: [agent] (claude-code)");
      expect(md).toContain("## Recent context");
      expect(md).toContain("[principal] (principal) first note");
      expect(md).toContain("[agent] (claude-code) second note");
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// council.propose_close
// ---------------------------------------------------------------------------

describe("council.propose_close", () => {
  it("writes an agent_provisional decision with closure_type=NULL", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.propose_close",
        arguments: {
          projectId: s.projectId,
          endorsedPoints: ["use option B"],
          rejectedPoints: ["option A"],
          unresolvedPoints: [],
          doNotRelitigate: ["do not reintroduce 'secure capability'"],
          currentCut: "option B locked",
          whatWouldReopen: "if Sen paragraph moves earlier",
          rationale: "agent consensus reached",
        },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      const decision = sc.decision as {
        kind: string;
        actorKind: string;
        closureType: string | null;
        whatWouldReopen: string;
      };
      expect(decision.kind).toBe("agent_provisional");
      expect(decision.actorKind).toBe("delegate");
      expect(decision.closureType).toBeNull();
      expect(decision.whatWouldReopen).toBe(
        "if Sen paragraph moves earlier",
      );
    } finally {
      await close();
    }
  });

  it("rejects propose_close with empty whatWouldReopen", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.propose_close",
        arguments: {
          projectId: s.projectId,
          whatWouldReopen: "   ",
        },
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
    } finally {
      await close();
    }
  });

  it("does NOT accept closure_type on the propose_close path (principal sets it on approval)", async () => {
    // The propose_close handler doesn't have a closure_type input
    // field at all; passing it through structuredJson would not flow
    // anywhere since the handler ignores unknown args. But we verify
    // the resulting decision row has closure_type=NULL regardless.
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.propose_close",
        arguments: {
          projectId: s.projectId,
          whatWouldReopen: "test",
          // closure-shape arg the API does NOT accept:
          closureType: "overrule",
        } as unknown as Record<string, unknown>,
      });
      expect(result.isError).toBeFalsy();
      const decId = (
        structuredOf(result).decision as { id: string }
      ).id;
      const [row] = await db
        .select()
        .from(schema.decision)
        .where(eq(schema.decision.id, decId));
      expect(row!.closureType).toBeNull();
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// council.end
// ---------------------------------------------------------------------------

describe("council.end", () => {
  it("closes the active council as principal and clears the pointer", async () => {
    const s = await seed();
    writeCurrentProjectId(s.projectId);
    const { client, close } = await bootClient(s);
    try {
      await client.callTool({
        name: "council.respond",
        arguments: {
          body: "agent contribution before principal closure",
          structuredJson: { claims: ["the proposal is ready"] },
        },
      });
      await client.callTool({
        name: "council.propose_close",
        arguments: {
          endorsedPoints: ["the proposal is ready"],
          doNotRelitigate: ["do not reopen discarded alternative"],
          whatWouldReopen: "new evidence",
          rationale: "agent proposal",
        },
      });

      const result = await client.callTool({
        name: "council.end",
        arguments: { note: "principal says close from Codex" },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      expect(sc.projectKey).toBeDefined();
      expect(sc.markdown as string).toContain("closed (normal)");
      expect(sc.markdown as string).toContain("principal says close from Codex");
      expect(readCurrentProjectId()).toBeNull();

      const rows = await db
        .select()
        .from(schema.decision)
        .where(eq(schema.decision.projectId, s.projectId));
      const approved = rows.find((d) => d.kind === "principal_approved");
      expect(approved).toBeDefined();
      expect(approved!.actorKind).toBe("principal");
      expect(approved!.closureType).toBe("normal");
      expect(approved!.endorsedPoints).toEqual(["the proposal is ready"]);
      expect(approved!.doNotRelitigate).toEqual([
        "do not reopen discarded alternative",
      ]);
      expect(approved!.whatWouldReopen).toBe("new evidence");
      expect(approved!.rationale).toBe("principal says close from Codex");
    } finally {
      await close();
    }
  });

  it("rejects end when no substantive entry exists", async () => {
    const s = await seed();
    writeCurrentProjectId(s.projectId);
    const { client, close } = await bootClient(s);
    try {
      const result = await client.callTool({
        name: "council.end",
        arguments: {},
      });
      expect(result.isError).toBeTruthy();
      const sc = structuredOf(result);
      expect(sc.code).toBe("invalid_input");
      expect(sc.message as string).toContain("No council state to close yet");
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-tool integration: full council loop
// ---------------------------------------------------------------------------

describe("C2 integration — full loop reflected in handoff", () => {
  it("respond → challenge → revise → propose_close updates handoff state", async () => {
    const s = await seed();
    const { client, close } = await bootClient(s);
    try {
      // 1. Respond
      const draft = await client.callTool({
        name: "council.respond",
        arguments: {
          projectId: s.projectId,
          body: "draft",
          structuredJson: { claims: ["c1"] },
        },
      });
      const draftId = (structuredOf(draft).entry as { id: string }).id;

      // 2. Challenge
      const review = await client.callTool({
        name: "council.challenge",
        arguments: {
          projectId: s.projectId,
          targetEntryId: draftId,
          body: "challenge",
          structuredJson: {
            challenges: [
              { target_entry_id: draftId, severity: "blocker", text: "fix" },
            ],
          },
        },
      });
      const reviewId = (structuredOf(review).entry as { id: string }).id;

      // 3. Revise
      await client.callTool({
        name: "council.revise",
        arguments: {
          projectId: s.projectId,
          parentEntryId: draftId,
          body: "revised",
          structuredJson: {
            claims: ["c2"],
            resolves_entry_ids: [reviewId],
          },
        },
      });

      // 4. Propose close
      await client.callTool({
        name: "council.propose_close",
        arguments: {
          projectId: s.projectId,
          endorsedPoints: ["agreed on c2"],
          doNotRelitigate: ["do not reopen c1"],
          whatWouldReopen: "test failure",
        },
      });

      // 5. Handoff reflects all of the above.
      const handoff = await client.callTool({
        name: "council.handoff",
        arguments: { projectId: s.projectId },
      });
      const sc = structuredOf(handoff);
      expect(sc.stateSource).toBe("agent_provisional");
      expect(sc.endorsedPoints).toEqual(["agreed on c2"]);
      expect(sc.doNotRelitigate).toEqual(["do not reopen c1"]);
      expect(sc.whatWouldReopen).toBe("test failure");
      const entries = sc.entries as Array<{ kind: string }>;
      expect(entries.map((e) => e.kind).sort()).toEqual(
        ["draft", "review", "revision"].sort(),
      );
      const decisions = sc.decisions as Array<{ kind: string }>;
      expect(decisions).toHaveLength(1);
      expect(decisions[0]!.kind).toBe("agent_provisional");
    } finally {
      await close();
    }
  });
});
