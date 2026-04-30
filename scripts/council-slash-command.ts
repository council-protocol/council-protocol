#!/usr/bin/env tsx
/**
 * Clean slash-command bridge for Claude Code and Codex.
 *
 * This script keeps HTTP/proxy/header/JSON mechanics out of the agent
 * transcript. Slash-command files run exactly this helper, then follow
 * the compact output markers below.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

type HandlerResponse =
  | { ok: true; kind: "status"; markdown: string; projectKey: string | null }
  | {
      ok: true;
      kind: "session_started";
      projectId: string;
      projectKey: string;
      nextActionPrompt: string;
    }
  | {
      ok: true;
      kind: "directive_written";
      projectKey: string;
      nextActionPrompt: string;
    }
  | {
      ok: true;
      kind: "agent_action";
      projectKey: string;
      nextActionPrompt: string;
    }
  | { ok: true; kind: "alias_set"; windowId: string; alias: string }
  | {
      ok: true;
      kind: "note_recorded";
      projectKey: string;
      entryId: string;
      markdown: string;
    }
  | {
      ok: true;
      kind: "ended";
      projectKey: string;
      decisionId: string;
      markdown: string;
    }
  | { ok: false; error: string; hint?: string }
  | { error: string; hint?: string; message?: string };

type CliArgs = {
  agentLabel: string;
  commandArgs: string;
};

const NEXT_BEGIN = "COUNCIL_NEXT_ACTION_BEGIN";
const NEXT_END = "COUNCIL_NEXT_ACTION_END";

async function main(): Promise<void> {
  if (process.argv.slice(2).some((arg) => arg === "-h" || arg === "--help")) {
    printHelp();
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  const stateDir = process.env.COUNCIL_STATE_DIR || join(homedir(), ".council");
  const email = firstNonEmpty(
    process.env.COUNCIL_PRINCIPAL_EMAIL,
    readOptional(join(stateDir, "principal-email")),
  );
  if (!email) {
    console.log(
      "Council error: principal email is not configured. Write ~/.council/principal-email.",
    );
    return;
  }

  const baseUrl = firstNonEmpty(
    process.env.COUNCIL_API_BASE_URL,
    readOptional(join(stateDir, "api-base-url")),
    "http://127.0.0.1:3000",
  )!;
  const windowId = resolveWindowId();
  const alias = windowId ? readAlias(stateDir, windowId) : "";
  // Codex strips the outer quotes from $ARGUMENTS before bash sees
  // them. The bridge's parser uses a leading double-quote as the
  // signal for "this is a /council \"<topic>\" start form" — without
  // the quote it treats the first token as a subcommand verb and
  // returns "unknown subcommand". Heuristic: if the args aren't empty,
  // aren't already quoted, and don't begin with a known verb, treat
  // them as a topic and re-quote.
  const reQuoted = ensureTopicQuoted(args.commandArgs);
  const command = `/council ${reQuoted}`.trim();
  const response = await postCommand(baseUrl, {
    command,
    windowId,
    alias,
    agentLabel: args.agentLabel,
    email,
  });
  printResponse(response, baseUrl);
}

/**
 * Verbs the bridge's command parser recognises. If the first token
 * of $ARGUMENTS matches one of these we leave the args alone; if it
 * doesn't (and the args aren't already quoted), the args are a topic
 * and we re-add the outer quotes Codex stripped.
 */
const KNOWN_VERBS = new Set([
  "directive",
  "respond",
  "memo",
  "note",
  "alias",
  "end",
]);

export function ensureTopicQuoted(args: string): string {
  if (!args) return "";
  // Already quoted (either ASCII " or curly “”).
  if (args.startsWith('"') || args.startsWith("“")) return args;
  const firstToken = args.split(/\s+/, 1)[0] ?? "";
  if (KNOWN_VERBS.has(firstToken)) return args;
  // Looks like a topic — wrap. Escape any embedded ASCII quotes so the
  // bridge's quote-matcher doesn't terminate early.
  const escaped = args.replace(/"/g, '\\"');
  return `"${escaped}"`;
}

function parseArgs(argv: string[]): CliArgs {
  let agentLabel = "";
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--agent-label") {
      agentLabel = argv[++i] ?? "";
      continue;
    }
    if (arg === "--") {
      rest.push(...argv.slice(i + 1));
      break;
    }
    rest.push(arg);
  }
  if (!agentLabel) agentLabel = "unknown-agent";
  return { agentLabel, commandArgs: rest.join(" ").trim() };
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: council-slash-command [--agent-label <label>] -- [council arguments]",
      "",
      "Normally invoked by Claude Code's /council slash command.",
      "",
      "Examples:",
      '  council-slash-command --agent-label claude-code -- "topic"',
      "  council-slash-command --agent-label claude-code -- respond",
      "  council-slash-command --agent-label claude-code -- note important context",
      "  council-slash-command --agent-label claude-code -- end final rationale",
      "",
      "Requires the local Council API bridge (`pnpm council:api`).",
    ].join("\n") + "\n",
  );
}

function firstNonEmpty(
  ...values: Array<string | undefined | null>
): string | null {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function readOptional(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

function resolveWindowId(): string | null {
  const fromEnv = firstNonEmpty(
    process.env.COUNCIL_WINDOW_ID,
    process.env.WT_SESSION,
    process.env.TERM_SESSION_ID,
    process.env.WEZTERM_PANE,
  );
  if (fromEnv) return fromEnv;

  try {
    const fd0 = readlinkSync("/proc/self/fd/0");
    if (fd0.startsWith("/dev/")) return fd0;
  } catch {
    // continue to ps fallback
  }

  for (const pid of parentPidChain(process.pid)) {
    try {
      const tty = execFileSync("ps", ["-o", "tty=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (tty && tty !== "?") {
        return tty.startsWith("/") ? tty : `/dev/${tty}`;
      }
    } catch {
      // keep walking the parent chain
    }
  }
  return null;
}

function parentPidChain(pid: number): number[] {
  const out: number[] = [];
  let current = pid;
  for (let i = 0; i < 8; i += 1) {
    const stat = readOptional(`/proc/${current}/stat`);
    if (!stat) break;
    const end = stat.lastIndexOf(")");
    const rest = stat.slice(end + 2).split(/\s+/);
    const ppid = Number(rest[1]);
    if (!Number.isFinite(ppid) || ppid <= 1) break;
    out.push(ppid);
    current = ppid;
  }
  return out;
}

function readAlias(stateDir: string, windowId: string): string {
  try {
    const aliases = JSON.parse(
      readFileSync(join(stateDir, "aliases.json"), "utf8"),
    ) as Record<string, unknown>;
    const value = aliases[windowId];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

function postCommand(
  baseUrl: string,
  input: {
    command: string;
    windowId: string | null;
    alias: string;
    agentLabel: string;
    email: string;
  },
): Promise<HandlerResponse> {
  const url = new URL("/api/command", baseUrl);
  const body = JSON.stringify({
    command: input.command,
    windowId: input.windowId,
    alias: input.alias,
    agentLabel: input.agentLabel,
  });

  return new Promise((resolve) => {
    const req = request(
      {
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 80,
        path: url.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "X-COUNCIL-Principal-Email": input.email,
          Host: url.host,
        },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(data) as HandlerResponse);
          } catch {
            resolve({
              error: "invalid_response",
              message: data.slice(0, 500),
            });
          }
        });
      },
    );
    req.on("error", (err) => {
      resolve({ error: "api_unreachable", message: err.message });
    });
    req.end(body);
  });
}

function printResponse(response: HandlerResponse, baseUrl: string): void {
  if ("ok" in response && response.ok === true) {
    switch (response.kind) {
      case "status":
        console.log(response.markdown);
        return;
      case "alias_set":
        console.log(`Alias \`${response.alias}\` set for this window.`);
        return;
      case "directive_written":
        console.log(response.nextActionPrompt);
        return;
      case "session_started":
        console.log(`Council \`${response.projectKey}\` started.`);
        printNextAction(response.nextActionPrompt);
        return;
      case "agent_action":
        printNextAction(response.nextActionPrompt);
        return;
      case "ended":
        console.log(response.markdown);
        return;
      case "note_recorded":
        console.log(response.markdown);
        return;
    }
  }
  const message =
    "error" in response
      ? response.error
      : "unknown_error";
  const hint = "hint" in response ? response.hint : undefined;
  console.log(`Council error: ${message}`);
  if (hint) console.log(`Hint: ${hint}`);
  if ("message" in response && response.message) {
    console.log(`Detail: ${response.message}`);
  }
}

function printNextAction(prompt: string): void {
  console.log(NEXT_BEGIN);
  console.log(prompt);
  console.log(NEXT_END);
}

if (isDirectRun()) {
  main().catch((err) => {
    console.log(
      `Council error: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
}

function isDirectRun(): boolean {
  const invoked = process.argv[1] ?? "";
  return (
    invoked.endsWith("/council-slash-command.ts") ||
    invoked.endsWith("\\council-slash-command.ts") ||
    invoked.endsWith("/council-slash-command.js") ||
    invoked.endsWith("\\council-slash-command.js")
  );
}
