#!/usr/bin/env tsx
/**
 * Council /api/command HTTP server (C4).
 *
 * Minimal node:http server that mounts the command bridge on port
 * COUNCIL_API_PORT (default 3000). Slash command bodies POST here.
 *
 * Auth + parsing + dispatch lives in lib/web/api-command.ts. This
 * script just wires the route to the network.
 *
 * Run from any cwd:
 *   pnpm exec tsx scripts/council-api.ts
 *
 * In production-style installs, slash commands set
 * COUNCIL_API_BASE_URL so they target the right port.
 *
 * Same env-load discipline as scripts/council-mcp.ts: load
 * .env.local from script-relative path before any module that
 * touches env.
 */
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
try {
  loadEnvFile(path.join(scriptDir, "..", ".env.local"));
} catch {
  // .env.local optional
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[council-api] fatal: ${msg}\n`);
  process.exit(1);
});

async function main(): Promise<void> {
  const { getDb } = await import("@/lib/db/client");
  const { handleCommandRequest } = await import("@/lib/web/api-command");
  const { handleCloseRequest } = await import("@/lib/web/api-close");
  const db = getDb();

  const port = Number(process.env.COUNCIL_API_PORT ?? "3000");
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    throw new Error(`invalid COUNCIL_API_PORT: ${process.env.COUNCIL_API_PORT}`);
  }

  const server = createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      const pathname = (req.url ?? "/").split("?")[0]!;
      try {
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
        res.end(JSON.stringify({ error: "not_found", path: req.url }));
      } catch (err) {
        // Defensive — handlers catch their own errors; this is for
        // crashes in the wrapper itself.
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
        }
        res.end(
          JSON.stringify({
            error: "internal_error",
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
  );

  // Bind localhost-only — refuse external connections at the network
  // layer too. (The handlers ALSO check the host header.)
  server.listen(port, "127.0.0.1", () => {
    process.stderr.write(
      `[council-api] listening on http://127.0.0.1:${port}\n` +
        "  POST /api/command   (slash-command bridge)\n" +
        "  GET  /close/:id     (principal closure page)\n",
    );
  });

  // Graceful shutdown on SIGINT / SIGTERM.
  const shutdown = (signal: string) => {
    process.stderr.write(`[council-api] received ${signal}; shutting down\n`);
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
