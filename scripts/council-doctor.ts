#!/usr/bin/env tsx
/**
 * Council local install doctor.
 *
 * Checks the pieces that must line up before dogfood:
 * database, migrations, principal identity, local API, Claude command,
 * and Codex MCP config.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { principalEmailPath, resolvePrincipalEmail } from "@/lib/web/principal-email";

const scriptDir = dirname(fileURLToPath(import.meta.url));
try {
  loadEnvFile(join(scriptDir, "..", ".env.local"));
} catch {
  // .env.local is optional.
}

type Check = {
  level: "ok" | "warn" | "fail";
  name: string;
  detail: string;
};

const checks: Check[] = [];

if (process.argv.slice(2).some((arg) => arg === "-h" || arg === "--help")) {
  printHelp();
  process.exit(0);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  checks.push({ level: "fail", name: "doctor crashed", detail: msg });
  printChecks();
  process.exit(1);
});

async function main(): Promise<void> {
  checkNode();
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    checks.push({
      level: "fail",
      name: "DATABASE_URL",
      detail: "not set; copy .env.example to .env.local and edit it",
    });
  } else {
    checks.push({ level: "ok", name: "DATABASE_URL", detail: maskDbUrl(dbUrl) });
    await checkDatabase(dbUrl);
  }

  await checkPrincipal(dbUrl);
  await checkApi();
  checkClaudeCommand();
  checkCodexConfig();

  printChecks();
  if (checks.some((c) => c.level === "fail")) process.exit(1);
}

function checkNode(): void {
  const major = Number(process.versions.node.split(".")[0]);
  checks.push({
    level: major >= 20 ? "ok" : "fail",
    name: "Node.js",
    detail: `${process.version} (requires >=20)`,
  });
}

async function checkDatabase(connectionString: string): Promise<void> {
  const pool = new Pool({ connectionString });
  try {
    await pool.query("select 1");
    checks.push({ level: "ok", name: "database connection", detail: "connected" });

    const requiredTables = ["users", "agent_identity", "project", "entry", "decision"];
    const tableResult = await pool.query<{ table_name: string }>(
      `
        select table_name
        from information_schema.tables
        where table_schema = 'public'
          and table_name = any($1::text[])
      `,
      [requiredTables],
    );
    const present = new Set(tableResult.rows.map((r) => r.table_name));
    const missing = requiredTables.filter((t) => !present.has(t));
    checks.push({
      level: missing.length === 0 ? "ok" : "fail",
      name: "database schema",
      detail:
        missing.length === 0
          ? "all core tables present"
          : `missing tables: ${missing.join(", ")}; run migrations`,
    });

    const noteEnum = await pool.query<{ ok: boolean }>(
      `
        select exists (
          select 1
          from pg_type t
          join pg_enum e on e.enumtypid = t.oid
          where t.typname = 'entry_kind'
            and e.enumlabel = 'note'
        ) as ok
      `,
    );
    checks.push({
      level: noteEnum.rows[0]?.ok ? "ok" : "fail",
      name: "entry_kind.note migration",
      detail: noteEnum.rows[0]?.ok
        ? "note enum value present"
        : "missing; run pnpm council:setup --email you@example.com",
    });
  } catch (err) {
    checks.push({
      level: "fail",
      name: "database connection",
      detail: err instanceof Error ? err.message : String(err),
    });
  } finally {
    await pool.end();
  }
}

async function checkPrincipal(dbUrl: string | undefined): Promise<void> {
  const email = resolvePrincipalEmail();
  if (!email) {
    checks.push({
      level: "fail",
      name: "principal email",
      detail: `not set; run pnpm council:setup --email you@example.com`,
    });
    return;
  }
  checks.push({
    level: "ok",
    name: "principal email",
    detail: `${email} (${principalEmailPath()})`,
  });

  if (!dbUrl) return;
  const pool = new Pool({ connectionString: dbUrl });
  try {
    const result = await pool.query<{ n: string }>(
      "select count(*)::text as n from users where email = $1",
      [email],
    );
    checks.push({
      level: result.rows[0]?.n === "1" ? "ok" : "fail",
      name: "principal users row",
      detail:
        result.rows[0]?.n === "1"
          ? "found"
          : "not found; run pnpm council:setup --email you@example.com",
    });
  } catch (err) {
    checks.push({
      level: "warn",
      name: "principal users row",
      detail: err instanceof Error ? err.message : String(err),
    });
  } finally {
    await pool.end();
  }
}

async function checkApi(): Promise<void> {
  const base = (
    process.env.COUNCIL_API_BASE_URL?.trim() || "http://127.0.0.1:3000"
  ).replace(/\/+$/, "");
  const email = resolvePrincipalEmail();
  try {
    const res = await fetch(`${base}/api/command`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(email ? { "X-COUNCIL-Principal-Email": email } : {}),
      },
      body: JSON.stringify({ command: "/council", windowId: "doctor" }),
      signal: AbortSignal.timeout(1500),
    });
    checks.push({
      level: res.ok ? "ok" : "warn",
      name: "local API",
      detail: `${base} responded HTTP ${res.status}`,
    });
  } catch (err) {
    checks.push({
      level: "warn",
      name: "local API",
      detail: `${base} not reachable; start it with pnpm council:api`,
    });
  }
}

function checkClaudeCommand(): void {
  const path = join(homedir(), ".claude", "commands", "council.md");
  checks.push({
    level: existsSync(path) ? "ok" : "warn",
    name: "Claude slash command",
    detail: existsSync(path)
      ? path
      : "not installed; run pnpm council:print-claude-commands > see README",
  });
}

function checkCodexConfig(): void {
  const path = join(homedir(), ".codex", "config.toml");
  if (!existsSync(path)) {
    checks.push({
      level: "warn",
      name: "Codex MCP config",
      detail: "missing ~/.codex/config.toml",
    });
    return;
  }
  const text = readFileSync(path, "utf8");
  checks.push({
    level: text.includes("[mcp_servers.council]") ? "ok" : "warn",
    name: "Codex MCP config",
    detail: text.includes("[mcp_servers.council]")
      ? "council server configured"
      : "no [mcp_servers.council] block found",
  });
}

function printChecks(): void {
  for (const c of checks) {
    const prefix =
      c.level === "ok" ? "[ok]" : c.level === "warn" ? "[warn]" : "[fail]";
    process.stdout.write(`${prefix} ${c.name}: ${c.detail}\n`);
  }
  const fails = checks.filter((c) => c.level === "fail").length;
  const warns = checks.filter((c) => c.level === "warn").length;
  process.stdout.write(`\n${checks.length} checks, ${fails} failed, ${warns} warning(s).\n`);
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: pnpm council:doctor",
      "",
      "Checks the local Council install:",
      "- Node.js version",
      "- DATABASE_URL and database schema",
      "- principal email and users row",
      "- local API bridge",
      "- Claude slash command",
      "- Codex MCP config",
    ].join("\n") + "\n",
  );
}

function maskDbUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return "<set>";
  }
}
