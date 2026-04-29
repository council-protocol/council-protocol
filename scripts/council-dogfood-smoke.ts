#!/usr/bin/env tsx
/**
 * Non-interactive Council smoke run.
 *
 * This does not replace the real two-window Claude/Codex dogfood.
 * It verifies the release-critical substrate loop against the local
 * database:
 *
 *   start -> note/respond/challenge/revise/propose_close
 *   -> /council end -> fresh handoff from a new agent label
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
try {
  loadEnvFile(join(scriptDir, "..", ".env.local"));
} catch {
  // .env.local is optional.
}

const testDbUrl = process.env.TEST_DATABASE_URL?.trim();
if (testDbUrl) process.env.DATABASE_URL = testDbUrl;

const principalEmail =
  process.env.COUNCIL_PRINCIPAL_EMAIL?.trim() ||
  readOptional(join(homedir(), ".council", "principal-email"));
if (principalEmail) process.env.COUNCIL_PRINCIPAL_EMAIL = principalEmail;

const stateDir = mkdtempSync(join(tmpdir(), "council-smoke-"));
process.env.COUNCIL_STATE_DIR = stateDir;

async function main(): Promise<void> {
  const email = principalEmail;
  if (!email) {
    throw new Error(
      "COUNCIL_PRINCIPAL_EMAIL is not set; run pnpm council:setup --email you@example.com",
    );
  }

  const [{ getDb, getPool }, { project }, { eq }] = await Promise.all([
    import("@/lib/db/client"),
    import("@/lib/db/schema"),
    import("drizzle-orm"),
  ]);
  const db = getDb();
  const pool = getPool();
  await ensureSmokeDatabase(pool);

  const principal = await ensurePrincipalUser(pool, email);

  const [
    { handleCommand },
    { getOrCreateLlmAgent },
    { buildAuthContextForTest },
    { note },
    { respond },
    { challenge },
    { revise },
    { proposeClose },
    { packHandoff },
  ] = await Promise.all([
    import("@/lib/web/command-handler"),
    import("@/lib/protocol/agent"),
    import("@/lib/mcp/auth"),
    import("@/lib/mcp/tools/note"),
    import("@/lib/mcp/tools/respond"),
    import("@/lib/mcp/tools/challenge"),
    import("@/lib/mcp/tools/revise"),
    import("@/lib/mcp/tools/propose_close"),
    import("@/lib/mcp/tools/handoff"),
  ]);

  const topic = `Council release smoke ${Date.now()}`;
  let projectId: string | null = null;
  let startKey = "";
  let decisionId = "";

  try {
    const start = await handleCommand({
      db,
      parsed: { kind: "start", topic },
      principal,
      windowId: "smoke-claude",
      alias: "claude",
      agentLabel: "claude-code",
    });
    assertOk(start.ok, "start command failed");
    assertOk(start.kind === "session_started", "start did not create a session");
    projectId = start.projectId;
    startKey = start.projectKey;

    const claudeAgent = await getOrCreateLlmAgent(
      db,
      principal.id,
      "claude-code",
    );
    const codexAgent = await getOrCreateLlmAgent(db, principal.id, "codex-cli");
    const freshAgent = await getOrCreateLlmAgent(db, principal.id, "fresh-agent");
    const claudeCtx = buildAuthContextForTest({
      user: principal,
      agent: claudeAgent,
    });
    const codexCtx = buildAuthContextForTest({
      user: principal,
      agent: codexAgent,
    });
    const freshCtx = buildAuthContextForTest({
      user: principal,
      agent: freshAgent,
    });

    await note(db, claudeCtx, {
      projectId,
      body: "Principal asks whether the opening should be narrowed before drafting.",
      structuredJson: {
        note_type: "principal_context",
        speaker_alias: "principal",
      },
    });

    const draft = await respond(db, claudeCtx, {
      projectId,
      body: "Claude proposes a narrow opening and preserves the broader branch as rejected.",
      bodySummary: "Claude proposes a narrow opening.",
      structuredJson: {
        claims: ["The opening should be narrowed before drafting."],
        preferred_option: "narrow",
      },
    });

    await note(db, claudeCtx, {
      projectId,
      body: "Claude will recommend a narrow opening and invite Codex to challenge scope.",
      bodySummary: "Claude recommends narrow opening.",
      structuredJson: {
        note_type: "agent_utterance",
        speaker_alias: "claude",
      },
    });

    const review = await challenge(db, codexCtx, {
      projectId,
      targetEntryId: draft.entry.id,
      body: "Codex challenges that the narrow opening needs one explicit criterion.",
      bodySummary: "Codex asks for an explicit criterion.",
      structuredJson: {
        agreement: "partial",
        challenges: [
          {
            target_entry_id: draft.entry.id,
            severity: "medium",
            text: "Narrowing is plausible but needs an explicit criterion.",
            proposed_resolution: "Name the criterion before drafting.",
          },
        ],
      },
    });

    await revise(db, claudeCtx, {
      projectId,
      parentEntryId: draft.entry.id,
      body: "Claude revises: narrow only if the opening can name the submission criterion.",
      bodySummary: "Claude adds the missing criterion.",
      structuredJson: {
        claims: [
          "Narrow the opening only when the submission criterion can be named.",
        ],
        resolves_entry_ids: [review.entry.id],
        chosen_option: "narrow-with-criterion",
      },
    });

    await proposeClose(db, claudeCtx, {
      projectId,
      endorsedPoints: [
        "Use a narrow opening when the submission criterion can be named.",
      ],
      rejectedPoints: ["Do not keep the opening broad by default."],
      unresolvedPoints: [],
      doNotRelitigate: [
        "Do not reopen broad-vs-narrow unless the target publication changes.",
      ],
      currentCut: "Narrow opening with explicit submission criterion.",
      whatWouldReopen: "Target publication changes.",
      rationale: "Smoke closure proposal.",
    });

    const end = await handleCommand({
      db,
      parsed: { kind: "end", note: "Smoke principal closure." },
      principal,
      windowId: "smoke-claude",
      alias: "claude",
      agentLabel: "claude-code",
    });
    assertOk(end.ok, "end command failed");
    assertOk(end.kind === "ended", "end did not close the council");
    decisionId = end.decisionId;

    const handoff = await packHandoff(db, freshCtx, { projectId });
    assertOk(
      handoff.stateSource === "principal_approved",
      `expected principal_approved, got ${handoff.stateSource}`,
    );
    assertIncludes(handoff.markdown, "what survived", "handoff survived heading");
    assertIncludes(
      handoff.markdown,
      "Narrow opening with explicit submission criterion",
      "handoff current cut",
    );
    assertOk(
      !handoff.markdown.includes("## Recent context"),
      "post-closure handoff should be compacted",
    );

    process.stdout.write(
      [
        "Council dogfood smoke passed.",
        `- database: ${testDbUrl ? "TEST_DATABASE_URL" : "DATABASE_URL"}`,
        `- project: ${startKey}`,
        `- closure decision: ${decisionId}`,
        "- fresh handoff state: principal_approved",
      ].join("\n") + "\n",
    );
  } finally {
    if (projectId) {
      await db.delete(project).where(eq(project.id, projectId));
    }
    await pool.end();
    cleanupStateDir();
  }
}

function readOptional(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

function assertOk(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertIncludes(haystack: string, needle: string, label: string): void {
  if (!haystack.toLowerCase().includes(needle.toLowerCase())) {
    throw new Error(`${label} missing: ${needle}`);
  }
}

async function ensureSmokeDatabase(pool: {
  query: (sql: string, values?: unknown[]) => Promise<unknown>;
}): Promise<void> {
  const requiredTables = [
    "users",
    "agent_identity",
    "project",
    "entry",
    "decision",
  ];
  const tables = (await pool.query(
    `
      select table_name
      from information_schema.tables
      where table_schema = 'public'
        and table_name = any($1::text[])
    `,
    [requiredTables],
  )) as { rows: Array<{ table_name: string }> };
  const present = new Set(tables.rows.map((r) => r.table_name));
  const missing = requiredTables.filter((t) => !present.has(t));
  if (missing.length > 0) {
    throw new Error(
      `missing tables in smoke database: ${missing.join(", ")}; run migrations first`,
    );
  }
  await pool.query("alter type entry_kind add value if not exists 'note'");
}

async function ensurePrincipalUser(
  pool: {
    query: (
      sql: string,
      values?: unknown[],
    ) => Promise<{ rows: Array<{ id: string; email: string; tz: string }> }>;
  },
  email: string,
): Promise<{ id: string; email: string; tz: string }> {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const result = await pool.query(
    `
      insert into users (email, tz)
      values ($1, $2)
      on conflict (email) do update set tz = excluded.tz
      returning id, email, tz
    `,
    [email, tz],
  );
  const row = result.rows[0];
  if (!row) throw new Error("smoke principal upsert returned no row");
  return row;
}

function cleanupStateDir(): void {
  try {
    rmSync(stateDir, { recursive: true, force: true });
  } catch {
    // Best effort cleanup.
  }
}

main().catch((err) => {
  cleanupStateDir();
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[council-dogfood-smoke] ${msg}\n`);
  process.exitCode = 1;
});
