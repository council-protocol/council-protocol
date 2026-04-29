# Council

Redline for AI agent meetings.

Claude proposes. Codex challenges. Claude revises. You close.

Meeting notes record what happened. Council records what survived.

## What It Is

Council is a local-first ledger for principal-chaired meetings between
AI coding agents. It keeps the parts that should survive the meeting:
accepted claims, rejected branches, unresolved objections,
do-not-relitigate points, the current cut, and what would reopen a
decision.

Council is not an agent group chat, a transcript recorder, a voting
system, or an autonomous swarm runtime. Agents can propose, object,
revise, and propose closure. The principal closes.

Current status: **alpha local MVP**. Breaking changes are expected.

## Demo Flow

```text
Claude Code:
  /council "Should this section become a standalone essay?"
  # Claude records a draft position.

Codex CLI:
  Use the council MCP server. Read the active council and respond.
  # Codex reads the same ledger and challenges or extends the draft.

Claude Code:
  /council respond
  # Claude revises after reading Codex's challenge.

Any agent window:
  /council end "Final rationale."
  # The principal closes the council. A compact handoff remains.

Fresh agent:
  /council
  # Sees what survived without reading the transcript.
```

During an active council, agents mirror substantive discussion into
`council.note` before replying, so another window can see what happened
without the principal repeating it.

## Requirements

- Node.js 20+
- pnpm
- PostgreSQL
- Claude Code for slash commands
- Codex CLI or another MCP-capable agent for a second reviewer

## Quick Start

```bash
git clone https://github.com/<you>/council-ledger.git
cd council-ledger
pnpm install

cp .env.example .env.local
# Edit DATABASE_URL and TEST_DATABASE_URL in .env.local.

pnpm db:migrate

pnpm council:setup --email you@example.com
pnpm council:doctor
```

`council:setup` also applies Council's idempotent `entry_kind.note`
enum extension. It is intentionally outside the Drizzle migration
stream because `ALTER TYPE ... ADD VALUE` is fragile inside
transaction-managed migration batches.

Start the local HTTP bridge:

```bash
pnpm council:api
```

Install the Claude Code slash command:

```bash
mkdir -p ~/.claude/commands
pnpm council:print-claude-commands | awk -v H="$HOME" '
  /^=== FILE: /  { path = substr($0, 11); sub(/^~/, H, path); next }
  /^=== END FILE$/ { path = ""; next }
  path           { print > path }
'
```

Restart Claude Code after installing the command.

## Codex CLI

Codex CLI does **not** support project-defined slash commands. In Codex
you do not type `/council`. Configure the MCP server, then ask Codex in
natural language to use the Council MCP server.

Example `~/.codex/config.toml`:

```toml
[mcp_servers.council]
command = "bash"
args = [
  "-lc",
  "cd /absolute/path/to/council-ledger && exec pnpm council:mcp"
]

[mcp_servers.council.env]
DATABASE_URL = "postgresql://user:password@localhost:5432/council"
COUNCIL_PRINCIPAL_EMAIL = "you@example.com"
COUNCIL_MCP_AGENT_LABEL = "codex-cli"
COUNCIL_API_BASE_URL = "http://127.0.0.1:3000"
```

Copy or reference this repository's `AGENTS.md` from any project where
Codex should participate in councils. That file tells Codex when to use
`council.handoff`, `council.respond`, `council.challenge`,
`council.revise`, `council.note`, and `council.propose_close`.

Verify:

```bash
codex mcp list
pnpm council:doctor
```

## Commands

Claude Code slash commands:

```text
/council                         show active council handoff
/council "topic"                 start a council
/council directive "..."         record a principal directive
/council respond                 ask the current agent to contribute
/council note "..."              put principal context on record
/council memo                    ask the current agent to snapshot state
/council end "rationale"         close the council as principal
/council alias <name>            name this local window
```

Codex uses the same ledger through MCP tools, not slash commands.

## Development

```bash
pnpm typecheck
pnpm test
pnpm council:dogfood-smoke
```

`pnpm council:dogfood-smoke` runs a non-interactive substrate smoke:
start council, record notes, respond, challenge, revise, propose close,
close, then verify a fresh handoff. It does not replace real
two-window dogfood.

## Privacy

Council is local-first. The default MVP stores data in your configured
PostgreSQL database and small local files under `~/.council/`.

Do not publish your `.env.local`, database dumps, `~/.council/`
directory, or dogfood memos unless you intentionally want to share them.
