/**
 * Slash command body — shared template.
 *
 * Both Claude Code and Codex CLI consume this body as the markdown
 * content of their custom slash command file. Differs only by:
 *   - frontmatter format (Claude markdown vs Codex plugin)
 *   - X-COUNCIL-Agent-Label header value
 *
 * The body is intentionally written for AGENT execution. When the
 * user types `/council "topic"` (or any subcommand), the agent
 * client reads this file, hands the body to the agent (Claude /
 * Codex) as the system prompt for this turn, and the agent runs
 * the Bash command, parses the JSON, and either displays markdown
 * or executes a next-action prompt.
 */

export type ClientKind = "claude-code" | "codex-cli";

export const CLAUDE_DESCRIPTION =
  "Council — start, contribute, direct, memo, alias, end. The agent " +
  "calls the local /api/command bridge and follows the next-action " +
  "prompt the bridge returns.";

const COMMAND_BODY_TEMPLATE = (clientLabel: ClientKind) =>
  `User invoked the slash command \`/council $ARGUMENTS\`.

You are an agent participating in a Council session. The local
\`/api/command\` HTTP bridge is the single principal-side interface
for Council; it owns project creation, principal directives, and
state-file writes. You (the agent) own MCP-side writes via
\`council.respond\` / \`council.challenge\` / \`council.revise\` /
\`council.memo\` / \`council.propose_close\`.

## Step 1 — resolve env

Read these from env (with file fallbacks under \`~/.council/\`):

- \`COUNCIL_PRINCIPAL_EMAIL\` — required
- \`COUNCIL_API_BASE_URL\` — defaults to \`http://localhost:3000\`
- \`COUNCIL_WINDOW_ID\` — optional but recommended; falls back to
  \`WT_SESSION\`, \`TERM_SESSION_ID\`, \`WEZTERM_PANE\`

Resolve the local alias for this window from \`~/.council/aliases.json\`
(best-effort).

## Step 2 — POST the command

Run via Bash:

!\`set -euo pipefail
STATE_DIR="$HOME/.council"
EMAIL="$\{COUNCIL_PRINCIPAL_EMAIL:-}"
if [ -z "$EMAIL" ] && [ -f "$STATE_DIR/principal-email" ]; then
  EMAIL="$(cat "$STATE_DIR/principal-email")"
fi
BASE_URL="$\{COUNCIL_API_BASE_URL:-}"
if [ -z "$BASE_URL" ] && [ -f "$STATE_DIR/api-base-url" ]; then
  BASE_URL="$(cat "$STATE_DIR/api-base-url")"
fi
BASE_URL="$\{BASE_URL:-http://localhost:3000\}"
WINDOW_ID="$\{COUNCIL_WINDOW_ID:-$\{WT_SESSION:-$\{TERM_SESSION_ID:-$\{WEZTERM_PANE:-\}\}\}\}"
ALIAS=""
if [ -n "$WINDOW_ID" ] && [ -f "$STATE_DIR/aliases.json" ]; then
  ALIAS="$(node -e 'const fs = require("fs"); const [file, key] = process.argv.slice(1); try { const data = JSON.parse(fs.readFileSync(file, "utf8")); const value = data[key]; if (typeof value === "string") process.stdout.write(value); } catch {}' "$STATE_DIR/aliases.json" "$WINDOW_ID")"
fi

if [ -z "$EMAIL" ]; then
  echo '{"ok":false,"error":"COUNCIL_PRINCIPAL_EMAIL not set; export it or write ~/.council/principal-email"}'
  exit 0
fi

CMD="/council $ARGUMENTS"
JSON_BODY="$(node -e 'const [command, windowId, alias, agentLabel] = process.argv.slice(1); process.stdout.write(JSON.stringify({ command, windowId, alias, agentLabel }));' "$CMD" "$WINDOW_ID" "$ALIAS" "${clientLabel}")"

curl -sS -X POST "$BASE_URL/api/command" \\
  -H "Content-Type: application/json" \\
  -H "X-COUNCIL-Principal-Email: $EMAIL" \\
  -d "$JSON_BODY"
\`

## Step 3 — interpret the JSON response

Parse the JSON. Branch on \`kind\`:

- \`status\` → print \`markdown\` verbatim. Stop.
- \`alias_set\` → print "Alias \`<alias>\` set for window \`<windowId>\`". Stop.
- \`session_started\` → print "Council \`<projectKey>\` started." then
  EXECUTE \`nextActionPrompt\` as your task for THIS turn.
- \`directive_written\` → print "Principal directive recorded." then
  show \`nextActionPrompt\` so the principal sees who acts next. Do
  NOT auto-execute (the directive may be addressed to another window).
- \`agent_action\` → EXECUTE \`nextActionPrompt\` as your task for THIS
  turn. This includes calling MCP tools (\`council.handoff\`, then
  \`council.respond\` / \`council.challenge\` / \`council.revise\` /
  \`council.memo\` / \`council.propose_close\`) per the prompt
  instructions.
- \`ended\` → EXECUTE \`nextActionPrompt\` (synthesize memo + propose
  closure). After \`council.propose_close\` lands, print the close
  page URL by prefixing the response's \`closeUrl\` with
  \`$BASE_URL\` and tell the principal to open it.
- \`{ ok: false, error, hint }\` → print error and hint, stop.

## Hard rules

- Never invent a project id; the bridge maintains the active project
  via \`~/.council/current-project\`. \`/council\` queries it; you do
  not.
- Never call \`council.directive\` or \`council.approve\` from MCP —
  they are not exposed; principal writes flow through the HTTP bridge
  (this very command) and the close page.
- \`council.respond\` is not free chat. Always include claims /
  challenges / resolves_entry_ids per the next-action prompt's
  requirements.
- If \`nextActionPrompt\` instructs you to "stand by", do exactly
  that — print the directive and wait for the principal to switch
  windows. Do not act.
`;

export function commandBody(client: ClientKind): string {
  return COMMAND_BODY_TEMPLATE(client);
}

// ---------------------------------------------------------------------------
// Claude Code frontmatter
// ---------------------------------------------------------------------------
//
// Per Anthropic slash command docs, ~/.claude/commands/<name>.md is
// the file. Frontmatter declares description, argument-hint, and
// allowed-tools. The body uses `!`-prefix Bash and `$ARGUMENTS`
// interpolation.

export function claudeCommandFile(): { path: string; content: string } {
  const front = [
    "---",
    `description: ${CLAUDE_DESCRIPTION}`,
    'argument-hint: \'"<topic>" | respond | directive "..." | memo | alias <name> | end\'',
    "allowed-tools: Bash(curl:*), Bash(node:*), Bash(cat:*)",
    "---",
    "",
  ].join("\n");
  return {
    path: "~/.claude/commands/council.md",
    content: front + commandBody("claude-code"),
  };
}

// ---------------------------------------------------------------------------
// Codex CLI plugin command
// ---------------------------------------------------------------------------
//
// Per spec UX1 §5.4: Codex's slash command system requires a SPIKE
// before assumptions. We ship a single throwaway `/council-test`
// command that proves Codex CLI loads home-local plugin commands
// and triggers the body. Once verified, the same body template
// becomes the real `/council` command.

const CODEX_PLUGIN_RELATIVE_DIR = ".codex/plugins/council-commands/commands";
const CODEX_PLUGIN_MANIFEST_PATH =
  "~/.codex/plugins/council-commands/.codex-plugin/plugin.json";

export function codexPluginManifestFile(): { path: string; content: string } {
  return {
    path: CODEX_PLUGIN_MANIFEST_PATH,
    content: JSON.stringify(
      {
        name: "council-commands",
        version: "0.1.0",
        description:
          "Council slash commands for Codex CLI: start, steer, and resume local agent councils.",
        author: {
          name: "Hui",
        },
        license: "Apache-2.0",
        interface: {
          displayName: "Council Commands",
          shortDescription:
            "Slash-command bridge to the local Council ledger",
          longDescription:
            "Start and steer principal-chaired Council sessions from Codex using the local Council API bridge.",
          developerName: "Hui",
          category: "Productivity",
          capabilities: ["Read", "Write"],
        },
      },
      null,
      2,
    ),
  };
}

export function codexCommandFile(): { path: string; content: string } {
  // Same body, different agent label header. Codex reads markdown
  // command files with frontmatter; the exact frontmatter keys may
  // differ from Claude — we use a minimal description-only block
  // to maximize portability.
  const front = [
    "---",
    `description: ${CLAUDE_DESCRIPTION}`,
    "---",
    "",
  ].join("\n");
  return {
    path: `~/${CODEX_PLUGIN_RELATIVE_DIR}/council.md`,
    content: front + commandBody("codex-cli"),
  };
}

export function codexSpikeFile(): { path: string; content: string } {
  const body = [
    "---",
    "description: Council Codex spike — proves Codex CLI loads home-local plugin commands.",
    "---",
    "",
    "User invoked `/council-test`.",
    "",
    "Run via Bash:",
    "",
    "!`echo 'Codex council-test command file loaded successfully.'`",
    "",
    "If this prints in your Codex session, the home-local plugin path is",
    "live. Proceed to install the real `/council` command. If it does",
    "NOT print, DO NOT install the real commands — research the canonical",
    "Codex command path and update the installer.",
  ].join("\n");
  return {
    path: `~/${CODEX_PLUGIN_RELATIVE_DIR}/council-test.md`,
    content: body,
  };
}
