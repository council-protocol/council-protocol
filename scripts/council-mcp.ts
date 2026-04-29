#!/usr/bin/env tsx
/**
 * Council MCP server entry — boots a stdio MCP server.
 *
 * Run from any cwd:
 *   COUNCIL_PRINCIPAL_EMAIL=you@example.com \
 *     COUNCIL_MCP_AGENT_LABEL=claude-code \
 *     pnpm exec tsx scripts/council-mcp.ts
 *
 * Or wire into Claude Code / Codex CLI by pointing your MCP config at:
 *   command: tsx
 *   args: [absolute_path_to/scripts/council-mcp.ts]
 *   env:
 *     COUNCIL_PRINCIPAL_EMAIL: ...
 *     COUNCIL_MCP_AGENT_LABEL: claude-code | codex-cli
 *     COUNCIL_API_BASE_URL: http://localhost:3000   # for slash commands (C4)
 *     COUNCIL_WINDOW_ID: ...                         # optional, per-window
 *
 * IMPORTANT — env-load ordering: ESM hoists static imports above any
 * top-level statement, so `loadEnvFile(...)` runs before any module
 * that touches env. Use script-relative path so MCP clients spawning
 * with their own cwd still find .env.local.
 *
 * Logging discipline: stdio MCP transport uses STDOUT for protocol
 * frames, so server-side diagnostics MUST go to stderr only. Never
 * write to stdout from this entry except via the SDK.
 */
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
try {
  loadEnvFile(path.join(scriptDir, "..", ".env.local"));
} catch {
  // .env.local is optional; env may already be in shell env.
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[council-mcp] fatal: ${msg}\n`);
  process.exit(1);
});

async function main(): Promise<void> {
  const { getDb } = await import("@/lib/db/client");
  const { buildCouncilMcpServer } = await import("@/lib/mcp/server");
  const { StdioServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/stdio.js"
  );

  const server = await buildCouncilMcpServer({ db: getDb() });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  process.stderr.write("[council-mcp] connected on stdio\n");
}
