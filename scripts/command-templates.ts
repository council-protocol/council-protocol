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
 * Codex) as the system prompt for this turn, and the agent runs one
 * local helper script. The helper hides HTTP/proxy/header/JSON
 * mechanics from the transcript.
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

## Step 1 — run the bridge once

Run exactly this Bash command once. Do not replace it with curl and do
not retry with verbose networking flags unless the helper itself asks
for that.

!\`${slashHelperCommand(clientLabel)}
\`

## Step 2 — interpret the helper output

The helper prints clean markdown or a next-action block:

- If output contains \`COUNCIL_NEXT_ACTION_BEGIN\`, execute only the
  text between that marker and \`COUNCIL_NEXT_ACTION_END\` as your task
  for THIS turn. This includes calling MCP tools (\`council.handoff\`,
  then
  \`council.respond\` / \`council.challenge\` / \`council.revise\` /
  \`council.memo\` / \`council.propose_close\`) per the prompt
  instructions.
- Otherwise print the helper output verbatim and stop.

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
  that — print the directive and wait. Do not tell the principal which
  window or agent to use next.
- Do not print cross-window routing hints such as \`→ Codex ...\` or
  \`→ Claude ...\`. The principal controls turn-taking.
- Do not shell out to \`python3\`, \`jq\`, \`awk\`, or similar to
  inspect or pretty-print MCP tool responses. The handoff and other
  council.* tools already return rendered markdown in the tool
  result; read it inline. Bash is reserved for the bridge POST
  above and for principal-instructed file edits — not for
  parsing your own tool output. (Disqualifying-feel rule per spec
  §12: "user looks at MCP tool names in the response".)
`;

export function commandBody(client: ClientKind): string {
  return COMMAND_BODY_TEMPLATE(client);
}

function slashHelperCommand(clientLabel: ClientKind): string {
  const root = process.env.COUNCIL_REPO_ROOT ?? process.cwd();
  return [
    "pnpm",
    "--dir",
    shellQuote(root),
    "--silent",
    "exec",
    "tsx",
    shellQuote(`${root}/scripts/council-slash-command.ts`),
    "--agent-label",
    shellQuote(clientLabel),
    "--",
    '"$ARGUMENTS"',
  ].join(" ");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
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
    "allowed-tools: Bash(pnpm:*)",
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
//
// IMPORTANT install location: Codex's home-local marketplace
// (~/.agents/plugins/marketplace.json with source=/home/hui) reads
// plugins from `~/plugins/<name>/`. Codex syncs that source into
// its derived cache at `~/.codex/plugins/cache/<marketplace>/<name>/local/`.
// We MUST install to the source — writes to the cache get clobbered
// on the next sync. Earlier dogfood iterations bounced between the
// two locations; this comment is here so the next person doesn't
// rediscover the same bug.

const CODEX_PLUGIN_RELATIVE_DIR = "plugins/council-commands";
const CODEX_PLUGIN_COMMANDS_DIR = `${CODEX_PLUGIN_RELATIVE_DIR}/commands`;
const CODEX_PLUGIN_MANIFEST_PATH = `~/${CODEX_PLUGIN_RELATIVE_DIR}/.codex-plugin/plugin.json`;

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
          // "Interactive" is REQUIRED for Codex to load the
          // plugin's commands/ as user-typeable slash commands.
          // Without it Codex silently skips command discovery — we
          // hit "Unrecognized command '/council-test'" until adding
          // it. Reference plugins (gmail, build-macos-apps, expo)
          // all declare "Interactive".
          capabilities: ["Interactive", "Read", "Write"],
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
    "# /council",
    "",
  ].join("\n");
  return {
    path: `~/${CODEX_PLUGIN_COMMANDS_DIR}/council.md`,
    content: front + commandBody("codex-cli"),
  };
}

export function codexSpikeFile(): { path: string; content: string } {
  const body = [
    "---",
    "description: Council Codex spike — proves Codex CLI loads home-local plugin commands.",
    "---",
    "",
    "# /council-test",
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
    path: `~/${CODEX_PLUGIN_COMMANDS_DIR}/council-test.md`,
    content: body,
  };
}
