/**
 * C2 — server shape conformance.
 *
 * Per spec §11 conformance test #9 + implementation-plan.md C2 + C4:
 *   - no public tool name starts with `ku.`
 *   - the public surface is exactly the 6 spec tools (5 verbs +
 *     `council.memo` added in C4 to back the /council memo and
 *     /council end persistence flow)
 *   - no principal-only operation is registered as an MCP tool
 *
 * Boots an in-memory MCP server, asks for tools/list, and asserts on
 * the wire shape.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
} from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import * as schema from "@/lib/db/schema";
import {
  buildCouncilMcpServer,
  PUBLIC_TOOL_NAMES,
} from "@/lib/mcp/server";
import { buildAuthContextForTest } from "@/lib/mcp/auth";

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

async function bootClient() {
  const ctx = buildAuthContextForTest({ user: null, agent: null });
  const server = await buildCouncilMcpServer({ db, authContext: ctx });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client(
    { name: "council-shape-test", version: "0.0.0" },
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

describe("C2 server shape — public Council surface", () => {
  it("exposes exactly the 7 spec-listed tools (no more, no less)", async () => {
    const { client, close } = await bootClient();
    try {
      const result = await client.listTools();
      const names = (result.tools as Array<{ name: string }>)
        .map((t) => t.name)
        .sort();
      expect(names).toEqual([...PUBLIC_TOOL_NAMES].sort());
    } finally {
      await close();
    }
  });

  it("registers no public tool name starting with `ku.`", async () => {
    const { client, close } = await bootClient();
    try {
      const result = await client.listTools();
      const kuLeak = (result.tools as Array<{ name: string }>).filter(
        (t) => t.name.startsWith("ku."),
      );
      expect(kuLeak).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("registers no principal-only operation (no directive/approve/overrule on MCP)", async () => {
    const { client, close } = await bootClient();
    try {
      const result = await client.listTools();
      const names = (result.tools as Array<{ name: string }>).map(
        (t) => t.name,
      );
      const principalOnly = [
        "council.directive",
        "council.approve",
        "council.overrule",
        "council.start",
      ];
      for (const banned of principalOnly) {
        expect(names).not.toContain(banned);
      }
    } finally {
      await close();
    }
  });

  it("PUBLIC_TOOL_NAMES is the source of truth and matches spec §7", () => {
    expect(PUBLIC_TOOL_NAMES).toEqual([
      "council.handoff",
      "council.respond",
      "council.challenge",
      "council.revise",
      "council.memo",
      "council.note",
      "council.propose_close",
    ]);
  });
});
