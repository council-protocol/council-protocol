/**
 * C1 agent identity tests.
 *
 * Pins:
 *   - hybrid: one row per (owner) WHERE kind='hybrid'
 *   - llm_agent: one row per (owner, label) WHERE kind='llm_agent'
 *   - getOrCreate* helpers are idempotent (race-tolerant)
 *
 * These guarantee Claude Code and Codex CLI get distinct actor_id rows
 * even when both Claude Code windows reuse the same MCP env (one row
 * per label).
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
import * as schema from "@/lib/db/schema";
import {
  getOrCreateLocalAgent,
  getOrCreateLlmAgent,
  findAgent,
} from "@/lib/protocol/agent";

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
    TRUNCATE
      decision, entry, project, agent_identity, users
    RESTART IDENTITY CASCADE
  `);
}

beforeEach(async () => {
  await truncateAll();
});

async function seedUser(suffix = "default") {
  const [u] = await db
    .insert(schema.users)
    .values({
      email: `c1-agent-${suffix}-${crypto.randomUUID()}@local`,
      tz: "UTC",
    })
    .returning();
  return u!;
}

describe("C1 agent identity — hybrid (legacy fallback)", () => {
  it("first call creates a hybrid agent for the user", async () => {
    const u = await seedUser("hybrid-create");
    const agent = await getOrCreateLocalAgent(db, u.id);
    expect(agent.kind).toBe("hybrid");
    expect(agent.ownerUserId).toBe(u.id);
  });

  it("second call returns the same hybrid agent (idempotent)", async () => {
    const u = await seedUser("hybrid-idem");
    const a1 = await getOrCreateLocalAgent(db, u.id);
    const a2 = await getOrCreateLocalAgent(db, u.id);
    expect(a2.id).toBe(a1.id);
  });

  it("two users get distinct hybrid agents", async () => {
    const u1 = await seedUser("u1-hybrid");
    const u2 = await seedUser("u2-hybrid");
    const a1 = await getOrCreateLocalAgent(db, u1.id);
    const a2 = await getOrCreateLocalAgent(db, u2.id);
    expect(a1.id).not.toBe(a2.id);
    expect(a1.ownerUserId).toBe(u1.id);
    expect(a2.ownerUserId).toBe(u2.id);
  });
});

describe("C1 agent identity — llm_agent (per-label)", () => {
  it("creates a fresh llm_agent row for a new label", async () => {
    const u = await seedUser("llm-new");
    const agent = await getOrCreateLlmAgent(db, u.id, "claude-code");
    expect(agent.kind).toBe("llm_agent");
    expect(agent.label).toBe("claude-code");
    expect(agent.ownerUserId).toBe(u.id);
  });

  it("same (user, label) pair returns the same row (idempotent)", async () => {
    const u = await seedUser("llm-idem");
    const a1 = await getOrCreateLlmAgent(db, u.id, "claude-code");
    const a2 = await getOrCreateLlmAgent(db, u.id, "claude-code");
    expect(a2.id).toBe(a1.id);
  });

  it("different labels for the same user produce distinct rows", async () => {
    const u = await seedUser("llm-diff-label");
    const claude = await getOrCreateLlmAgent(db, u.id, "claude-code");
    const codex = await getOrCreateLlmAgent(db, u.id, "codex-cli");
    expect(claude.id).not.toBe(codex.id);
    expect(claude.label).toBe("claude-code");
    expect(codex.label).toBe("codex-cli");
  });

  it("same label under different users produce distinct rows (owner-scoped)", async () => {
    const u1 = await seedUser("u1-shared-label");
    const u2 = await seedUser("u2-shared-label");
    const a1 = await getOrCreateLlmAgent(db, u1.id, "claude-code");
    const a2 = await getOrCreateLlmAgent(db, u2.id, "claude-code");
    expect(a1.id).not.toBe(a2.id);
    expect(a1.ownerUserId).toBe(u1.id);
    expect(a2.ownerUserId).toBe(u2.id);
  });

  it("hybrid and llm_agent rows for the same user coexist", async () => {
    const u = await seedUser("coexist");
    const hybrid = await getOrCreateLocalAgent(db, u.id);
    const llm = await getOrCreateLlmAgent(db, u.id, "claude-code");
    expect(hybrid.id).not.toBe(llm.id);
    expect(hybrid.kind).toBe("hybrid");
    expect(llm.kind).toBe("llm_agent");
  });

  it("rejects empty/whitespace label", async () => {
    const u = await seedUser("llm-empty");
    await expect(getOrCreateLlmAgent(db, u.id, "")).rejects.toThrow(
      /label must be non-empty/,
    );
    await expect(getOrCreateLlmAgent(db, u.id, "   ")).rejects.toThrow(
      /label must be non-empty/,
    );
  });
});

describe("C1 agent identity — concurrent insert race tolerance", () => {
  it("two parallel getOrCreateLocalAgent calls converge on one row", async () => {
    const u = await seedUser("hybrid-race");
    const [a1, a2] = await Promise.all([
      getOrCreateLocalAgent(db, u.id),
      getOrCreateLocalAgent(db, u.id),
    ]);
    expect(a1.id).toBe(a2.id);

    // Verify only one hybrid row exists for this user.
    const rows = await db.select().from(schema.agentIdentity);
    const hybridForUser = rows.filter(
      (r) => r.ownerUserId === u.id && r.kind === "hybrid",
    );
    expect(hybridForUser).toHaveLength(1);
  });

  it("two parallel getOrCreateLlmAgent(user, 'claude-code') converge", async () => {
    const u = await seedUser("llm-race");
    const [a1, a2] = await Promise.all([
      getOrCreateLlmAgent(db, u.id, "claude-code"),
      getOrCreateLlmAgent(db, u.id, "claude-code"),
    ]);
    expect(a1.id).toBe(a2.id);

    const rows = await db.select().from(schema.agentIdentity);
    const llmForUser = rows.filter(
      (r) =>
        r.ownerUserId === u.id &&
        r.kind === "llm_agent" &&
        r.label === "claude-code",
    );
    expect(llmForUser).toHaveLength(1);
  });
});

describe("C1 agent identity — findAgent", () => {
  it("returns the row for an existing agent id", async () => {
    const u = await seedUser("find-existing");
    const created = await getOrCreateLlmAgent(db, u.id, "claude-code");
    const found = await findAgent(db, created.id);
    expect(found?.id).toBe(created.id);
    expect(found?.label).toBe("claude-code");
  });

  it("returns null for an unknown id", async () => {
    const found = await findAgent(db, crypto.randomUUID());
    expect(found).toBeNull();
  });
});
