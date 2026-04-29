/**
 * C2 — public Council MCP tool behavior.
 *
 * Tests each of the 5 tools end-to-end through an in-memory MCP
 * client. Covers happy path + per-tool error envelope:
 *
 *   council.handoff       — read state; cross-principal → not_found
 *   council.respond       — claims required; structuredJson stamped
 *   council.challenge     — challenges + target_entry_id required
 *   council.revise        — claims + resolves_entry_ids required
 *   council.propose_close — whatWouldReopen required; closure_type
 *                            cannot be set on agent_provisional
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
import { eq } from "drizzle-orm";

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
                proposed_resolution: "use modified B",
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
          endorsedPoints: ["use modified B"],
          rejectedPoints: ["option A"],
          unresolvedPoints: [],
          doNotRelitigate: ["do not reintroduce 'secure capability'"],
          currentCut: "modified B locked",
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
