/**
 * C2 — MCP auth resolver tests.
 *
 * Pins the COUNCIL_PRINCIPAL_EMAIL + COUNCIL_MCP_AGENT_LABEL → context
 * mapping documented in lib/mcp/auth.ts.
 *
 * Critical: production MCP path NEVER returns actorKind='principal'.
 * Principal contexts only flow through buildAuthContextForTest (tests)
 * or the C5 close-page server action.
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
  resolveAuthFromEnv,
  buildAuthContextForTest,
  requireAuthenticated,
} from "@/lib/mcp/auth";
import { CouncilMcpError } from "@/lib/mcp/errors";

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
  delete process.env.COUNCIL_PRINCIPAL_EMAIL;
  delete process.env.COUNCIL_MCP_AGENT_LABEL;
});

describe("C2 auth — resolveAuthFromEnv", () => {
  it("returns anonymous when COUNCIL_PRINCIPAL_EMAIL is unset", async () => {
    const ctx = await resolveAuthFromEnv(db);
    expect(ctx.actorKind).toBe("anonymous");
    expect(ctx.principal).toBeNull();
    expect(ctx.delegateAgent).toBeNull();
  });

  it("returns anonymous when COUNCIL_PRINCIPAL_EMAIL is set but the user row doesn't exist", async () => {
    process.env.COUNCIL_PRINCIPAL_EMAIL = "ghost@example.com";
    const ctx = await resolveAuthFromEnv(db);
    expect(ctx.actorKind).toBe("anonymous");
  });

  it("returns delegate + hybrid agent when label is unset", async () => {
    const [u] = await db
      .insert(schema.users)
      .values({ email: "auth-hybrid@example.com", tz: "UTC" })
      .returning();
    process.env.COUNCIL_PRINCIPAL_EMAIL = u!.email;

    const ctx = await resolveAuthFromEnv(db);
    expect(ctx.actorKind).toBe("delegate");
    expect(ctx.principal?.id).toBe(u!.id);
    expect(ctx.delegateAgent?.kind).toBe("hybrid");
  });

  it("returns delegate + per-label llm_agent when COUNCIL_MCP_AGENT_LABEL is set", async () => {
    const [u] = await db
      .insert(schema.users)
      .values({ email: "auth-label@example.com", tz: "UTC" })
      .returning();
    process.env.COUNCIL_PRINCIPAL_EMAIL = u!.email;
    process.env.COUNCIL_MCP_AGENT_LABEL = "claude-code";

    const ctx = await resolveAuthFromEnv(db);
    expect(ctx.actorKind).toBe("delegate");
    expect(ctx.delegateAgent?.kind).toBe("llm_agent");
    expect(ctx.delegateAgent?.label).toBe("claude-code");
  });

  it("Claude and Codex labels resolve to distinct agent_identity rows", async () => {
    const [u] = await db
      .insert(schema.users)
      .values({ email: "auth-distinct@example.com", tz: "UTC" })
      .returning();
    process.env.COUNCIL_PRINCIPAL_EMAIL = u!.email;

    process.env.COUNCIL_MCP_AGENT_LABEL = "claude-code";
    const claudeCtx = await resolveAuthFromEnv(db);

    process.env.COUNCIL_MCP_AGENT_LABEL = "codex-cli";
    const codexCtx = await resolveAuthFromEnv(db);

    expect(claudeCtx.delegateAgent!.id).not.toBe(codexCtx.delegateAgent!.id);
    expect(claudeCtx.delegateAgent!.label).toBe("claude-code");
    expect(codexCtx.delegateAgent!.label).toBe("codex-cli");
  });

  it("NEVER returns actorKind='principal' from MCP env (production guarantee)", async () => {
    const [u] = await db
      .insert(schema.users)
      .values({ email: "no-principal@example.com", tz: "UTC" })
      .returning();
    process.env.COUNCIL_PRINCIPAL_EMAIL = u!.email;
    process.env.COUNCIL_MCP_AGENT_LABEL = "claude-code";

    const ctx = await resolveAuthFromEnv(db);
    // Even with the user authenticated and a label set, MCP path
    // collapses to 'delegate'. Principal context is reserved for
    // C5 close-page server action via buildAuthContextForTest /
    // buildPrincipalWebContext.
    expect(ctx.actorKind).not.toBe("principal");
    expect(ctx.actorKind).toBe("delegate");
  });

  it("trims whitespace in env values", async () => {
    process.env.COUNCIL_PRINCIPAL_EMAIL = "   ";
    const ctx = await resolveAuthFromEnv(db);
    expect(ctx.actorKind).toBe("anonymous");
  });
});

describe("C2 auth — requireAuthenticated", () => {
  it("throws not_authenticated for anonymous context", () => {
    const ctx = buildAuthContextForTest({ user: null, agent: null });
    expect(() => requireAuthenticated(ctx)).toThrow(CouncilMcpError);
    try {
      requireAuthenticated(ctx);
    } catch (err) {
      expect((err as CouncilMcpError).code).toBe("not_authenticated");
    }
  });

  it("passes for delegate context", () => {
    const ctx = buildAuthContextForTest({
      user: { id: "u-1", email: "a@b", tz: "UTC" },
      agent: {
        id: "a-1",
        label: "claude-code",
        kind: "llm_agent",
        ownerUserId: "u-1",
        createdAt: new Date(),
      },
    });
    expect(() => requireAuthenticated(ctx)).not.toThrow();
  });

  it("passes for principal context (test-only)", () => {
    const ctx = buildAuthContextForTest({
      user: { id: "u-1", email: "a@b", tz: "UTC" },
      agent: {
        id: "a-1",
        label: "Local",
        kind: "hybrid",
        ownerUserId: "u-1",
        createdAt: new Date(),
      },
      principalKind: true,
    });
    expect(() => requireAuthenticated(ctx)).not.toThrow();
    expect(ctx.actorKind).toBe("principal");
  });
});
