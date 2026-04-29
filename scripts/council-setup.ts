#!/usr/bin/env tsx
/**
 * Local setup helper for Council.
 *
 * This deliberately does not create databases or install client MCP
 * config. It only performs the two local steps that were easy to get
 * wrong during dogfood:
 *
 *   1. persist the principal email in ~/.council/principal-email
 *   2. ensure the matching users row exists in the configured DB
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

type Args = {
  email: string | null;
  tz: string;
};

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[council-setup] ${msg}\n`);
  process.exit(1);
});

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const email = args.email ?? resolvePrincipalEmail();
  if (!email) {
    throw new Error(
      "missing principal email; run `pnpm council:setup --email you@example.com`",
    );
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new Error(`invalid email: ${email}`);
  }

  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    throw new Error(
      "DATABASE_URL is not set; copy .env.example to .env.local and edit it first",
    );
  }

  writePrincipalEmail(email);
  await ensureNoteEntryKind(dbUrl);
  const user = await ensureUser(dbUrl, email, args.tz);

  process.stdout.write(
    [
      "Council local setup complete.",
      `- principal email: ${email}`,
      `- users row: ${user.id}`,
      `- timezone: ${user.tz}`,
      "- entry_kind.note: present",
      `- state file: ${principalEmailPath()}`,
      "",
      "Next:",
      "  pnpm council:doctor",
      "  pnpm council:api",
    ].join("\n") + "\n",
  );
}

function parseArgs(argv: string[]): Args {
  let email: string | null = null;
  let tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--email") {
      email = requireValue(argv, ++i, "--email");
    } else if (arg.startsWith("--email=")) {
      email = arg.slice("--email=".length);
    } else if (arg === "--tz") {
      tz = requireValue(argv, ++i, "--tz");
    } else if (arg.startsWith("--tz=")) {
      tz = arg.slice("--tz=".length);
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { email, tz };
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: pnpm council:setup --email you@example.com [--tz Area/City]",
      "",
      "Requires DATABASE_URL in .env.local or the environment.",
    ].join("\n") + "\n",
  );
}

function writePrincipalEmail(email: string): void {
  const path = principalEmailPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

  if (existsSync(path)) {
    const current = readFileSync(path, "utf8").trim();
    if (current === email) return;
  }
  writeFileSync(path, email + "\n", { encoding: "utf8", mode: 0o600 });
}

async function ensureUser(
  connectionString: string,
  email: string,
  tz: string,
): Promise<{ id: string; email: string; tz: string }> {
  const pool = new Pool({ connectionString });
  try {
    const table = await pool.query<{ exists: string | null }>(
      "select to_regclass('public.users') as exists",
    );
    if (!table.rows[0]?.exists) {
      throw new Error(
        "users table not found; run migrations first (`pnpm db:migrate`)",
      );
    }

    const result = await pool.query<{ id: string; email: string; tz: string }>(
      `
        insert into users (email, tz)
        values ($1, $2)
        on conflict (email) do update set tz = excluded.tz
        returning id, email, tz
      `,
      [email, tz],
    );
    const row = result.rows[0];
    if (!row) throw new Error("users upsert returned no row");
    return row;
  } finally {
    await pool.end();
  }
}

async function ensureNoteEntryKind(connectionString: string): Promise<void> {
  const pool = new Pool({ connectionString });
  try {
    const enumExists = await pool.query<{ ok: boolean }>(
      `
        select exists (
          select 1 from pg_type where typname = 'entry_kind'
        ) as ok
      `,
    );
    if (!enumExists.rows[0]?.ok) {
      throw new Error(
        "entry_kind enum not found; run base migrations first (`pnpm db:migrate`)",
      );
    }

    // Keep the one enum extension out of Drizzle's migration runner:
    // some Postgres / runner combinations still reject ALTER TYPE ADD
    // VALUE inside transaction-managed migration batches. Setup is
    // idempotent and explicit, so re-running it is safe.
    await pool.query("alter type entry_kind add value if not exists 'note'");
  } finally {
    await pool.end();
  }
}
