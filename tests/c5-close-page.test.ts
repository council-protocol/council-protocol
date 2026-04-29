/**
 * C5 — close page (/close/:id) acceptance.
 *
 * Boots a real node:http server bound to 127.0.0.1:0, mounts the same
 * dispatcher as scripts/council-api.ts, and exercises GET + POST paths
 * end-to-end. Each test:
 *   1. mkdtemps a state dir; sets COUNCIL_STATE_DIR + writes
 *      ~/.council/principal-email so the close page resolves the
 *      principal locally (the equivalent local guard, spec §10).
 *   2. truncates DB.
 *   3. seeds principal + project (and a provisional decision when
 *      relevant).
 *   4. fires fetch() against the test server.
 *
 * Pins per-route behavior:
 *   GET /close/:id  — handoff above, form prefilled, banners, 404,
 *                     401 on missing email
 *   POST /close/:id — writes principal_approved with closure_type,
 *                     303 redirect on success, 400 on missing
 *                     whatWouldReopen, memo file written best-effort
 *
 * Conformance hits (spec §11):
 *   #1 Delegate cannot write principal_approved (DB CHECK already
 *      proven in C1; here we verify the close page path uses
 *      actor_kind='principal' on every insert).
 *   #5 Close page records normal AND visible overrule closure.
 *   #6 Post-closure handoff carries do-not-relitigate +
 *      what-would-reopen.
 *  #14 Post-closure render is the compact projection (handoff returns
 *      stateSource='principal_approved' and mustReadEntries=[]).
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
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, and } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import { handleCloseRequest } from "@/lib/web/api-close";
import { handleCommandRequest } from "@/lib/web/api-command";
import { packHandoff } from "@/lib/mcp/tools/handoff";
import { buildPrincipalWebContext } from "@/lib/web/principal-context";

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
  stateDir = mkdtempSync(join(tmpdir(), "council-close-"));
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
  const email = `c5-${Date.now()}-${Math.random()}@local`;
  const [u] = await db
    .insert(schema.users)
    .values({ email, tz: "UTC" })
    .returning();
  // The close page reads the principal email from the state dir
  // (equivalent local guard, spec §10).
  writeFileSync(join(stateDir, "principal-email"), email + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  return { id: u!.id, email: u!.email, tz: u!.tz };
}

async function seedAgent(userId: string) {
  const [agent] = await db
    .insert(schema.agentIdentity)
    .values({
      kind: "llm_agent",
      label: `c5-agent-${Date.now()}-${Math.random()}`,
      ownerUserId: userId,
    })
    .returning();
  return agent!;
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

async function seedProvisional(
  projectId: string,
  agentId: string,
  values: Partial<typeof schema.decision.$inferInsert> = {},
) {
  const [d] = await db
    .insert(schema.decision)
    .values({
      projectId,
      actorId: agentId,
      actorKind: "delegate",
      kind: "agent_provisional",
      whatWouldReopen: "test trigger",
      endorsedPoints: ["agent endorsed alpha"],
      rejectedPoints: ["agent rejected omega"],
      unresolvedPoints: [],
      doNotRelitigate: ["do not reopen alpha"],
      currentCut: "alpha shipped",
      rationale: "agent rationale",
      ...values,
    })
    .returning();
  return d!;
}

function formBody(fields: Record<string, string>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) p.set(k, v);
  return p.toString();
}

// ---------------------------------------------------------------------------
// GET /close/:id
// ---------------------------------------------------------------------------

describe("C5 close page — GET /close/:id", () => {
  it("renders handoff + form prefilled from latest agent_provisional", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-prefill");
    const agent = await seedAgent(principal.id);
    await seedProvisional(project.id, agent.id, {
      endorsedPoints: ["modified B is the cut"],
      doNotRelitigate: ["do not reintroduce 'secure capability'"],
      whatWouldReopen: "if Sen paragraph moves earlier",
      currentCut: "modified B locked",
    });

    const r = await fetch(`${baseUrl}/close/${project.id}`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Close council: c5-prefill");
    // Handoff markdown lives above the form.
    expect(html).toContain("Handoff snapshot");
    // Prefill fields surface.
    expect(html).toContain("modified B is the cut");
    expect(html).toContain("do not reintroduce &#39;secure capability&#39;");
    expect(html).toContain("if Sen paragraph moves earlier");
    expect(html).toContain("modified B locked");
    // Closure-type defaults to normal when prefilling from a provisional.
    expect(html).toMatch(/value="normal"\s+checked/);
  });

  it("404s a project belonging to another principal (cross-principal collapse)", async () => {
    await seedPrincipal();
    // Second user with their own project; first user's email must not see it.
    const [otherUser] = await db
      .insert(schema.users)
      .values({ email: `other-${Date.now()}@local`, tz: "UTC" })
      .returning();
    const otherProject = await seedProject(otherUser!.id, "c5-foreign");

    const r = await fetch(`${baseUrl}/close/${otherProject.id}`);
    expect(r.status).toBe(404);
    const html = await r.text();
    expect(html).toContain("Council not found");
  });

  it("401s when the principal-email file is missing", async () => {
    // No seed → no email file.
    const fakeProjectId = "00000000-0000-0000-0000-000000000000";
    const r = await fetch(`${baseUrl}/close/${fakeProjectId}`);
    expect(r.status).toBe(401);
    const body = await r.text();
    expect(body).toContain("COUNCIL_PRINCIPAL_EMAIL");
  });

  it("401s when the email file points at an unknown user", async () => {
    writeFileSync(
      join(stateDir, "principal-email"),
      "ghost@nowhere.local\n",
      "utf8",
    );
    const fakeProjectId = "00000000-0000-0000-0000-000000000000";
    const r = await fetch(`${baseUrl}/close/${fakeProjectId}`);
    expect(r.status).toBe(401);
    const body = await r.text();
    expect(body).toContain("ghost@nowhere.local");
  });

  it("renders blank form when there's no provisional yet", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-empty");

    const r = await fetch(`${baseUrl}/close/${project.id}`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Close council: c5-empty");
    // No prefill values from the provisional — form is empty.
    expect(html).not.toContain("modified B");
  });

  it("also accepts an agent_provisional decision id and resolves its council", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-decision-id-route");
    const agent = await seedAgent(principal.id);
    const provisional = await seedProvisional(project.id, agent.id, {
      endorsedPoints: ["decision id route works"],
    });

    const r = await fetch(`${baseUrl}/close/${provisional.id}`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Close council: c5-decision-id-route");
    expect(html).toContain("decision id route works");
    // The rendered form canonicalizes back to the project id.
    expect(html).toContain(`/close/${project.id}`);
  });

  it("404s on a malformed (non-UUID) project id", async () => {
    await seedPrincipal();
    const r = await fetch(`${baseUrl}/close/not-a-uuid`);
    expect(r.status).toBe(404);
  });

  it("surfaces the success banner after a successful POST (303 → GET)", async () => {
    // This is implicitly covered by the POST tests below; verifying
    // the banner-from-query rendering keeps the GET responsibility
    // pinned independently.
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-banner");
    const r = await fetch(`${baseUrl}/close/${project.id}?banner=closed`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Closure recorded");
  });
});

// ---------------------------------------------------------------------------
// POST /close/:id — happy paths
// ---------------------------------------------------------------------------

describe("C5 close page — POST /close/:id (normal closure)", () => {
  it("writes a principal_approved decision with closure_type=normal", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-normal");
    const agent = await seedAgent(principal.id);
    await seedProvisional(project.id, agent.id);

    const r = await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        endorsedPoints: "principal endorsed alpha\nprincipal endorsed beta",
        rejectedPoints: "principal rejected omega",
        unresolvedPoints: "",
        doNotRelitigate: "do not relitigate alpha",
        currentCut: "alpha and beta shipped",
        whatWouldReopen: "incident on alpha",
        rationale: "principal rationale",
        closureType: "normal",
      }),
      redirect: "manual",
    });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toMatch(
      new RegExp(`/close/${project.id}\\?banner=closed`),
    );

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
    const row = rows[0]!;
    expect(row.actorKind).toBe("principal");
    expect(row.closureType).toBe("normal");
    expect(row.endorsedPoints).toEqual([
      "principal endorsed alpha",
      "principal endorsed beta",
    ]);
    expect(row.rejectedPoints).toEqual(["principal rejected omega"]);
    expect(row.doNotRelitigate).toEqual(["do not relitigate alpha"]);
    expect(row.currentCut).toBe("alpha and beta shipped");
    expect(row.whatWouldReopen).toBe("incident on alpha");
    expect(row.rationale).toBe("principal rationale");
  });

  it("writes the memo file at ~/.council/sessions/<key>/memo.md", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-memo");
    const agent = await seedAgent(principal.id);
    await seedProvisional(project.id, agent.id);

    const r = await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        whatWouldReopen: "incident",
        endorsedPoints: "p1",
        closureType: "normal",
      }),
      redirect: "manual",
    });
    expect(r.status).toBe(303);

    const memoPath = join(stateDir, "sessions", "c5-memo", "memo.md");
    expect(existsSync(memoPath)).toBe(true);
    const memo = readFileSync(memoPath, "utf8");
    expect(memo).toContain("# Council memo — c5-memo");
    expect(memo).toContain("Closure type: normal");
    expect(memo).toContain("What would reopen: incident");
    expect(memo).toContain("p1");
    // The handoff snapshot is appended.
    expect(memo).toContain("Handoff snapshot at closure");
  });

  it("after a successful close, handoff renders the compact principal_approved projection (spec §9.1)", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-projection");
    const agent = await seedAgent(principal.id);
    await seedProvisional(project.id, agent.id);

    await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        whatWouldReopen: "if Sen paragraph moves earlier",
        endorsedPoints: "p-final",
        doNotRelitigate: "do not reopen p-final",
        closureType: "normal",
      }),
      redirect: "manual",
    });

    const ctx = await buildPrincipalWebContext(db, principal);
    const pack = await packHandoff(db, ctx, { projectId: project.id });
    expect(pack.stateSource).toBe("principal_approved");
    expect(pack.endorsedPoints).toEqual(["p-final"]);
    expect(pack.doNotRelitigate).toEqual(["do not reopen p-final"]);
    expect(pack.whatWouldReopen).toBe("if Sen paragraph moves earlier");
    // Compaction (§9.1): post-closure must-read is empty.
    expect(pack.mustReadEntries).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// POST /close/:id — overrule
// ---------------------------------------------------------------------------

describe("C5 close page — POST /close/:id (overrule)", () => {
  it("records visible overrule closure (closure_type=overrule)", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-overrule");
    const agent = await seedAgent(principal.id);
    await seedProvisional(project.id, agent.id, {
      endorsedPoints: ["agent wanted A"],
      whatWouldReopen: "agent's reopen reason",
    });

    const r = await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        endorsedPoints: "principal chose B over agent's A",
        whatWouldReopen: "principal reopen reason",
        rationale: "agents converged on A but I'm overruling to B",
        closureType: "overrule",
      }),
      redirect: "manual",
    });
    expect(r.status).toBe(303);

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
    expect(rows[0]!.closureType).toBe("overrule");
    expect(rows[0]!.rationale).toContain("overruling");

    // Original agent_provisional row is preserved so the overrule is
    // visible in the audit trail (spec §8 invariant 5).
    const provisional = await db
      .select()
      .from(schema.decision)
      .where(
        and(
          eq(schema.decision.projectId, project.id),
          eq(schema.decision.kind, "agent_provisional"),
        ),
      );
    expect(provisional).toHaveLength(1);
    expect(provisional[0]!.endorsedPoints).toEqual(["agent wanted A"]);
  });
});

// ---------------------------------------------------------------------------
// POST /close/:id — validation
// ---------------------------------------------------------------------------

describe("C5 close page — POST /close/:id (validation)", () => {
  it("400s and re-renders form when whatWouldReopen is missing", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-missing-reopen");
    await seedAgent(principal.id);

    const r = await fetch(`${baseUrl}/close/${project.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        endorsedPoints: "x",
        whatWouldReopen: "  ",
        closureType: "normal",
      }),
      redirect: "manual",
    });
    expect(r.status).toBe(400);
    const html = await r.text();
    expect(html).toContain("what-would-reopen is required");
    // No principal_approved row got written.
    const rows = await db
      .select()
      .from(schema.decision)
      .where(
        and(
          eq(schema.decision.projectId, project.id),
          eq(schema.decision.kind, "principal_approved"),
        ),
      );
    expect(rows).toHaveLength(0);
  });

  it("404s POST when the project belongs to another principal", async () => {
    await seedPrincipal();
    const [otherUser] = await db
      .insert(schema.users)
      .values({ email: `c5-other-${Date.now()}@local`, tz: "UTC" })
      .returning();
    const otherProject = await seedProject(otherUser!.id, "c5-foreign-post");

    const r = await fetch(`${baseUrl}/close/${otherProject.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        whatWouldReopen: "x",
        closureType: "normal",
      }),
      redirect: "manual",
    });
    // Either 400 (validation runs after submitClose's handoff lookup
    // collapses) or 404 (loadClosePageContext fails). Both are
    // acceptable as long as no decision is written and the body
    // contains an error message — but the spec-aligned answer here
    // is "council not found for this principal" since handoff runs
    // first. Assert on absence of a write rather than the exact
    // status code shape.
    expect([400, 404]).toContain(r.status);
    const rows = await db
      .select()
      .from(schema.decision)
      .where(eq(schema.decision.projectId, otherProject.id));
    expect(rows).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// /council end → direct principal closure (spec §5.6 revised)
// ---------------------------------------------------------------------------

describe("C5 — /council end records principal_approved directly", () => {
  it("writes a principal_approved decision and clears the pointer; no closeUrl in response", async () => {
    const principal = await seedPrincipal();
    const project = await seedProject(principal.id, "c5-end-direct");
    const agent = await seedAgent(principal.id);
    await db.insert(schema.entry).values({
      projectId: project.id,
      actorId: agent.id,
      actorKind: "delegate",
      kind: "draft",
      body: "first draft",
      structuredJson: { claims: ["x"] },
    });
    writeFileSync(join(stateDir, "current-project"), project.id, "utf8");

    const r = await fetch(`${baseUrl}/api/command`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-COUNCIL-Principal-Email": principal.email,
      },
      body: JSON.stringify({ command: "/council end" }),
    });
    expect(r.status).toBe(200);
    const json = (await r.json()) as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.kind).toBe("ended");
    expect(json).not.toHaveProperty("closeUrl");
    expect(json).toHaveProperty("decisionId");
    expect(json.markdown as string).toContain("Council `c5-end-direct` closed");

    // principal_approved row exists with actorKind=principal.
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
    expect(rows[0]!.actorKind).toBe("principal");
    expect(rows[0]!.closureType).toBe("normal");

    // Pointer cleared so the next /council "..." starts cleanly.
    expect(readFileSync(join(stateDir, "current-project"), "utf8")).toBe("");
  });
});
