/**
 * C4 — /api/command HTTP wrapper auth + dispatch.
 *
 * These tests construct mock IncomingMessage / ServerResponse pairs
 * to exercise the wrapper without spinning up a real HTTP server.
 *
 * Pinned auth gates (in order):
 *   1. host header must match localhost — non-localhost → 403
 *   2. X-Forwarded-For must NOT be present → 403
 *   3. X-COUNCIL-Principal-Email or local principal-email required → 400
 *   4. email must resolve to a users row → 401
 *
 * Plus end-to-end dispatch: a valid `/council "<topic>"` call writes
 * the project + directive and updates the pointer.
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
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as schema from "@/lib/db/schema";
import { handleCommandRequest } from "@/lib/web/api-command";
import { readCurrentProjectId } from "@/lib/web/state-files";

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
  stateDir = mkdtempSync(join(tmpdir(), "council-api-"));
  process.env.COUNCIL_STATE_DIR = stateDir;
});

afterEach(() => {
  delete process.env.COUNCIL_STATE_DIR;
  rmSync(stateDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Mock req / res
// ---------------------------------------------------------------------------

type MockRequestArgs = {
  method?: string;
  host?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
};

function mockRequest(args: MockRequestArgs): IncomingMessage {
  const headers: Record<string, string | string[] | undefined> = {
    host: args.host ?? "localhost:3000",
    ...args.headers,
  };
  const bodyText =
    args.body === undefined
      ? ""
      : typeof args.body === "string"
        ? args.body
        : JSON.stringify(args.body);

  const stream = Readable.from([Buffer.from(bodyText, "utf8")]);
  const req = stream as IncomingMessage & { headers: typeof headers };
  req.method = args.method ?? "POST";
  req.url = "/api/command";
  req.headers = headers;
  return req;
}

type MockResult = {
  status: number | undefined;
  body: string;
  headers: Record<string, string>;
};

function mockResponse(): { res: ServerResponse; result: MockResult } {
  const result: MockResult = { status: undefined, body: "", headers: {} };
  let bodyChunks = "";
  const stream = new Writable({
    write(chunk, _enc, cb) {
      bodyChunks += chunk.toString();
      cb();
    },
  });
  const res = stream as unknown as ServerResponse;
  Object.defineProperty(res, "statusCode", {
    get() {
      return result.status ?? 200;
    },
    set(v: number) {
      result.status = v;
    },
  });
  res.setHeader = ((k: string, v: string | number | string[]) => {
    result.headers[k.toLowerCase()] = String(v);
    return res;
  }) as ServerResponse["setHeader"];
  const origEnd = res.end.bind(res);
  res.end = ((data?: string | Buffer) => {
    if (data) bodyChunks += data.toString();
    result.body = bodyChunks;
    return origEnd();
  }) as ServerResponse["end"];
  return { res, result };
}

async function call(req: IncomingMessage): Promise<MockResult> {
  const { res, result } = mockResponse();
  await handleCommandRequest(req, res, db);
  return result;
}

async function seedUser(): Promise<{ email: string; id: string }> {
  const [u] = await db
    .insert(schema.users)
    .values({
      email: `c4-api-${Date.now()}-${Math.random()}@local`,
      tz: "UTC",
    })
    .returning();
  return { email: u!.email, id: u!.id };
}

// ---------------------------------------------------------------------------
// Auth gates
// ---------------------------------------------------------------------------

describe("C4 api — auth gates", () => {
  it("non-localhost host → 403 non_localhost", async () => {
    const r = await call(
      mockRequest({ host: "evil.example.com", body: { command: "/council" } }),
    );
    expect(r.status).toBe(403);
    expect(JSON.parse(r.body)).toMatchObject({ error: "non_localhost" });
  });

  it("X-Forwarded-For present → 403 proxy_not_allowed", async () => {
    const r = await call(
      mockRequest({
        host: "localhost:3000",
        headers: { "x-forwarded-for": "1.2.3.4" },
        body: { command: "/council" },
      }),
    );
    expect(r.status).toBe(403);
    expect(JSON.parse(r.body)).toMatchObject({ error: "proxy_not_allowed" });
  });

  it("missing principal email → 400 missing_principal_email", async () => {
    delete process.env.COUNCIL_PRINCIPAL_EMAIL;
    const r = await call(
      mockRequest({ host: "localhost:3000", body: { command: "/council" } }),
    );
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body)).toMatchObject({
      error: "missing_principal_email",
    });
  });

  it("missing principal email header falls back to local principal-email file", async () => {
    delete process.env.COUNCIL_PRINCIPAL_EMAIL;
    const u = await seedUser();
    writeFileSync(join(stateDir, "principal-email"), u.email, "utf8");
    const r = await call(
      mockRequest({ host: "localhost:3000", body: { command: "/council" } }),
    );
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({
      ok: true,
      kind: "status",
    });
  });

  it("unknown principal email → 401 unknown_principal", async () => {
    const r = await call(
      mockRequest({
        host: "localhost:3000",
        headers: { "x-council-principal-email": "ghost@example.com" },
        body: { command: "/council" },
      }),
    );
    expect(r.status).toBe(401);
    expect(JSON.parse(r.body)).toMatchObject({ error: "unknown_principal" });
  });

  it("non-POST method → 405", async () => {
    const r = await call(
      mockRequest({ method: "GET", host: "localhost:3000" }),
    );
    expect(r.status).toBe(405);
  });

  it("accepts 127.0.0.1 host", async () => {
    const u = await seedUser();
    const r = await call(
      mockRequest({
        host: "127.0.0.1:3000",
        headers: { "x-council-principal-email": u.email },
        body: { command: "/council" },
      }),
    );
    expect(r.status).toBe(200);
  });

  it("accepts ipv6 [::1] host", async () => {
    const u = await seedUser();
    const r = await call(
      mockRequest({
        host: "[::1]:3000",
        headers: { "x-council-principal-email": u.email },
        body: { command: "/council" },
      }),
    );
    expect(r.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Body parsing
// ---------------------------------------------------------------------------

describe("C4 api — body parsing", () => {
  it("missing command → 400 missing_command", async () => {
    const u = await seedUser();
    const r = await call(
      mockRequest({
        host: "localhost:3000",
        headers: { "x-council-principal-email": u.email },
        body: {},
      }),
    );
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body)).toMatchObject({ error: "missing_command" });
  });

  it("non-JSON body → 400 invalid_json", async () => {
    const u = await seedUser();
    const r = await call(
      mockRequest({
        host: "localhost:3000",
        headers: { "x-council-principal-email": u.email },
        body: "not json {",
      }),
    );
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body)).toMatchObject({ error: "invalid_json" });
  });
});

// ---------------------------------------------------------------------------
// End-to-end: /council "<topic>" round-trip
// ---------------------------------------------------------------------------

describe("C4 api — end-to-end /council \"topic\"", () => {
  it("creates project, writes directive, updates pointer", async () => {
    const u = await seedUser();
    const r = await call(
      mockRequest({
        host: "localhost:3000",
        headers: { "x-council-principal-email": u.email },
        body: {
          command: '/council "default rate limit"',
          windowId: "/dev/pts/3",
          alias: null,
          agentLabel: "claude-code",
        },
      }),
    );
    expect(r.status).toBe(200);
    const parsed = JSON.parse(r.body);
    expect(parsed.ok).toBe(true);
    expect(parsed.kind).toBe("session_started");
    expect(parsed.projectKey).toBe("default-rate-limit");
    expect(parsed.nextActionPrompt).toContain(
      "Council `default-rate-limit` started",
    );

    // Pointer file written.
    expect(readCurrentProjectId()).toBe(parsed.projectId);

    // Project + directive in DB.
    const projects = await db.select().from(schema.project);
    expect(projects).toHaveLength(1);
    expect(projects[0]!.principalUserId).toBe(u.id);
    const entries = await db.select().from(schema.entry);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.kind).toBe("directive");
    expect(entries[0]!.actorKind).toBe("principal");
  });
});

// ---------------------------------------------------------------------------
// User-facing errors come back 200 with ok:false
// ---------------------------------------------------------------------------

describe("C4 api — user errors are not HTTP errors", () => {
  it("unknown subcommand → 200 with ok:false", async () => {
    const u = await seedUser();
    const r = await call(
      mockRequest({
        host: "localhost:3000",
        headers: { "x-council-principal-email": u.email },
        body: { command: "/council brouhaha" },
      }),
    );
    expect(r.status).toBe(200);
    const parsed = JSON.parse(r.body);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/unknown subcommand/);
  });
});
