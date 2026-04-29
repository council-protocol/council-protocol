/**
 * C6 — dogfood gate conformance.
 *
 * The remaining spec §11 conformance items not pinned by C1–C5:
 *
 *   #7  Fresh agent resume can answer the five state questions.
 *   #8  Claude and Codex actor labels are distinct (end-to-end via
 *       MCP, not just the agent_identity layer).
 *  #15  Close-page approval succeeds even if memo-file write fails;
 *       when write succeeds, ~/.council/sessions/<key>/memo.md exists.
 *
 * The dogfood gate itself ("the principal starts from Claude Code, Codex
 * responds without pasted transcript, ...") is operational — the principal
 * runs it from real terminals. This file locks the substrate
 * guarantees the dogfood depends on so that they don't regress
 * silently between dogfood passes.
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
import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, and } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import * as schema from "@/lib/db/schema";
import { handleCloseRequest } from "@/lib/web/api-close";
import { handleCommandRequest } from "@/lib/web/api-command";
import { buildCouncilMcpServer } from "@/lib/mcp/server";
import { buildAuthContextForTest } from "@/lib/mcp/auth";
import { getOrCreateLlmAgent } from "@/lib/protocol/agent";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:postgres@localhost:5432/council_test";

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let server: Server;
let baseUrl: string;
let stateDir: string;

beforeAll(async () => {
  pool = new Pool({ connectionString: TEST_DATABASE_URL });
  db = drizzle(pool, { schema });

  server = createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      const pathname = (req.url ?? "/").split("?")[0]!;
      if (pathname === "/api/command") {
        await handleCommandRequest(req, res, db);
        return;
      }
      if (pathname === "/close" || pathname.startsWith("/close/")) {
        await handleCloseRequest(req, res, db);
        return;
      }
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "not_found" }));
    },
  );
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no server address");
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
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
  stateDir = mkdtempSync(join(tmpdir(), "council-c6-"));
  process.env.COUNCIL_STATE_DIR = stateDir;
});

afterEach(() => {
  delete process.env.COUNCIL_STATE_DIR;
  delete process.env.COUNCIL_PRINCIPAL_EMAIL;
  rmSync(stateDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function seedPrincipal() {
  const email = `c6-${Date.now()}-${Math.random()}@local`;
  const [u] = await db
    .insert(schema.users)
    .values({ email, tz: "UTC" })
    .returning();
  writeFileSync(join(stateDir, "principal-email"), email + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return { id: u!.id, email: u!.email, tz: u!.tz };
}

async function seedProject(principalId: string, key: string) {
  const [p] = await db
    .insert(schema.project)
    .values({
      principalUserId: principalId,
      key,
      name: key,
    })
    .returning();
  return p!;
}

function formBody(fields: Record<string, string>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) p.set(k, v);
  return p.toString();
}

async function bootMcpClient(
  user: { id: string; email: string; tz: string },
  agentLabel: string,
) {
  const agent = await getOrCreateLlmAgent(db, user.id, agentLabel);
  const ctx = buildAuthContextForTest({ user, agent });
  const mcp = await buildCouncilMcpServer({ db, authContext: ctx });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverT);
  const client = new Client(
    { name: "c6-test", version: "0.0.0" },
    { capabilities: {} },
  );
  await client.connect(clientT);
  return {
    client,
    agent,
    close: async () => {
      await client.close();
      await mcp.close();
    },
  };
}

function structuredOf(result: unknown): Record<string, unknown> {
  const r = result as { structuredContent?: Record<string, unknown> };
  return r.structuredContent ?? {};
}

// ---------------------------------------------------------------------------
// #7 — Fresh agent resume answers the five state questions
// ---------------------------------------------------------------------------

describe("C6 conformance #7 — fresh agent resume answers the five state questions", () => {
  it("a brand-new MCP client (different label) reads handoff and gets all 5 answers from the principal_approved projection", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "sample-default-rate-limit");

    // Original Claude window writes a draft so the council is non-empty.
    const claude = await bootMcpClient(principal, "claude-code");
    try {
      await claude.client.callTool({
        name: "council.respond",
        arguments: {
          projectId: project.id,
          body: "draft option B",
          structuredJson: { claims: ["B preserves the normal-distribution transition"] },
        },
      });
    } finally {
      await claude.close();
    }

    // Principal closes via the close page with explicit values for all
    // five state questions.
    const closeResp = await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        endorsedPoints: "option B is the cut",
        rejectedPoints: "option A introduces capability vocab too early",
        unresolvedPoints: "Sen-paragraph placement",
        doNotRelitigate: "do not reintroduce 'secure capability'",
        currentCut: "option B locked",
        whatWouldReopen: "if Sen paragraph moves earlier than the entitlement frame",
        rationale: "after C-rounds, B-modified survives all blockers",
        closureType: "normal",
      }),
      redirect: "manual",
    });
    expect(closeResp.status).toBe(303);

    // A fresh agent — new label, never written anything — reads handoff.
    const fresh = await bootMcpClient(principal, "fresh-resumer-cli");
    try {
      const result = await fresh.client.callTool({
        name: "council.handoff",
        arguments: { projectId: project.id, purpose: "resume" },
      });
      expect(result.isError).toBeFalsy();
      const sc = structuredOf(result);
      expect(sc.stateSource).toBe("principal_approved");

      // Markdown answers all five state questions.
      const md = (
        result as { content: Array<{ type: string; text: string }> }
      ).content.find((c) => c.type === "text")?.text ?? "";
      expect(md).toContain("option B is the cut");
      expect(md).toContain("option A introduces capability vocab too early");
      expect(md).toContain("Sen-paragraph placement");
      expect(md).toContain("do not reintroduce 'secure capability'");
      expect(md).toContain("option B locked");
      expect(md).toContain(
        "if Sen paragraph moves earlier than the entitlement frame",
      );
      // Compaction also holds.
      expect(md).toContain("Council is closed.");
    } finally {
      await fresh.close();
    }
  });
});

// ---------------------------------------------------------------------------
// #8 — Claude and Codex actor labels are distinct (end-to-end)
// ---------------------------------------------------------------------------

describe("C6 conformance #8 — Claude and Codex actor labels are distinct", () => {
  it("two MCP clients with different labels write entries carrying distinct actor_id", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "sample-labels");

    const claude = await bootMcpClient(principal, "claude-code");
    const codex = await bootMcpClient(principal, "codex-cli");
    try {
      // Both agents respond to the same project.
      const claudeDraft = await claude.client.callTool({
        name: "council.respond",
        arguments: {
          projectId: project.id,
          body: "claude's option A",
          structuredJson: { claims: ["A is fine"] },
        },
      });
      const codexDraft = await codex.client.callTool({
        name: "council.respond",
        arguments: {
          projectId: project.id,
          body: "codex's option B",
          structuredJson: { claims: ["B is better"] },
        },
      });
      expect(claudeDraft.isError).toBeFalsy();
      expect(codexDraft.isError).toBeFalsy();

      const claudeEntry = structuredOf(claudeDraft).entry as {
        id: string;
        actorId: string;
      };
      const codexEntry = structuredOf(codexDraft).entry as {
        id: string;
        actorId: string;
      };
      expect(claudeEntry.actorId).not.toBe(codexEntry.actorId);
      expect(claude.agent.id).toBe(claudeEntry.actorId);
      expect(codex.agent.id).toBe(codexEntry.actorId);

      // And the labels are exactly the two agents we registered.
      const agents = await db
        .select()
        .from(schema.agentIdentity)
        .where(eq(schema.agentIdentity.ownerUserId, principal.id));
      const labels = agents
        .filter((a) => a.kind === "llm_agent")
        .map((a) => a.label)
        .sort();
      expect(labels).toEqual(["claude-code", "codex-cli"]);
    } finally {
      await claude.close();
      await codex.close();
    }
  });
});

// ---------------------------------------------------------------------------
// #15 — Memo-file write failure does not block closure
// ---------------------------------------------------------------------------

describe("C6 conformance #15 — memo-file write failure must not block closure", () => {
  it("decision lands even when ~/.council/sessions/ cannot be created", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "sample-memo-fail");

    // Pre-create <stateDir>/sessions as a regular FILE so mkdirSync
    // recursive cannot create a directory with that name. The memo
    // write inside writeMemoFile() will catch the resulting error
    // and return a warning; the principal_approved insert must
    // succeed regardless.
    writeFileSync(join(stateDir, "sessions"), "occupied", {
      encoding: "utf8",
      mode: 0o600,
    });

    const r = await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        endorsedPoints: "p-final",
        whatWouldReopen: "incident",
        closureType: "normal",
      }),
      redirect: "manual",
    });
    expect(r.status).toBe(303);
    const location = r.headers.get("location") ?? "";
    expect(location).toMatch(/banner=warn:/);
    expect(decodeURIComponent(location)).toContain("memo file write failed");

    // Decision row exists, and closure_type is set.
    const rows = await db
      .select()
      .from(schema.decision)
      .where(
        and(
          eq(schema.decision.projectId, project.id),
          eq(schema.decision.kind, "principal_approved"),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.closureType).toBe("normal");

    // The memo file did NOT get written (the directory cannot exist).
    const memoPath = join(stateDir, "sessions", "sample-memo-fail", "memo.md");
    expect(existsSync(memoPath)).toBe(false);
  });

  it("when the sessions tree is writable, memo.md is created (positive control)", async () => {
    // Positive control so the negative test above is meaningful.
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "sample-memo-ok");

    // Pre-create the sessions dir as a real directory; just to
    // exercise the existsSync-skips-mkdir branch.
    mkdirSync(join(stateDir, "sessions"), { recursive: true, mode: 0o700 });

    const r = await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        endorsedPoints: "p-final",
        whatWouldReopen: "incident",
        closureType: "normal",
      }),
      redirect: "manual",
    });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toMatch(/banner=closed/);

    const memoPath = join(stateDir, "sessions", "sample-memo-ok", "memo.md");
    expect(existsSync(memoPath)).toBe(true);
    const memo = readFileSync(memoPath, "utf8");
    expect(memo).toContain("# Council memo — sample-memo-ok");
  });
});
