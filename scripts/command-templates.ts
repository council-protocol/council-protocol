/**
 * Slash command body — Claude Code only.
 *
 * Codex CLI's `/` namespace is a *client* control surface (model,
 * status, mcp, review, ...) — it does NOT route to plugin-defined
 * slash commands. We learned this the hard way by trying to ship a
 * Codex plugin that mirrored the Claude Code `/council` shape; not
 * even OpenAI's own curated command-using plugins (build-macos-apps,
 * expo) trigger as `/<name>` in Codex CLI. See
 * `docs/dogfood-runbook.md` for the Codex side: it relies on the
 * `[mcp_servers.council]` config + AGENTS.md guidance, not slash
 * commands.
 *
 * This file therefore only emits the Claude Code command file. The
 * helper (`scripts/council-slash-command.ts`) does the real work and
 * keeps HTTP/JSON mechanics out of the agent transcript.
 */

export const CLAUDE_DESCRIPTION =
  "Council — start, contribute, direct, memo, alias, end. The agent " +
  "calls the local /api/command bridge and follows the next-action " +
  "prompt the bridge returns.";

const COMMAND_BODY_TEMPLATE = `User invoked the slash command \`/council $ARGUMENTS\`.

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

!\`${slashHelperCommand()}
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
- Keep council tool arguments compact. Codex/Claude may display MCP
  tool arguments in the UI, so \`body\` should be a short durable
  ledger summary, not the full prose you will say to the principal.
  Put detailed explanation in the final reply after the tool call.
- \`council.revise\` only resolves explicit \`review\`/\`import\`
  objections. If you are just converging with another draft, memo,
  directive, or note, call \`council.respond\` instead.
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
- Council active = on-record. When a council is active, record
  substantive turns into the ledger before your final reply:
    - principal's substantive turns →
      \`structuredJson.note_type='principal_context'\`,
      called as the FIRST thing in your turn (before your reply text)
    - if this turn will call \`council.respond\`,
      \`council.challenge\`, \`council.revise\`, \`council.memo\`, or
      \`council.propose_close\`, that structured entry is your
      on-record reply. Do NOT also write an \`agent_utterance\` note
      for the same content
    - use \`note_type='agent_utterance'\` only when your final reply is
      substantive but you are NOT writing another structured council
      entry in this turn
  Include \`speaker_alias\` (alias / 'principal' / agent label) and
  optionally \`relevance: 'context' | 'decision_relevant'\`. Skip
  notes for trivial turns ("ok", "continue", "yes that one") and
  for tool-call mechanics — notes are a meeting transcript, not a
  chat log.
`;

export function commandBody(): string {
  return COMMAND_BODY_TEMPLATE;
}

function slashHelperCommand(): string {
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
    "'claude-code'",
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
    'argument-hint: \'"<topic>" | respond | directive ... | note ... | memo | alias <name> | end\'',
    "allowed-tools: Bash(pnpm:*)",
    "---",
    "",
  ].join("\n");
  return {
    path: "~/.claude/commands/council.md",
    content: front + commandBody(),
  };
}
