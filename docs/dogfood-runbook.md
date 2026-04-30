# Council Dogfood Runbook

This runbook tests whether Council is better than copy-pasting between
agent windows. It assumes a single local principal, one Claude Code
window, and one Codex CLI window.

Pass criteria:

- The principal starts the council from an agent window.
- Claude and Codex both contribute through Council state, not pasted
  transcripts.
- No UUIDs, JSON blobs, fixture scripts, or raw MCP calls appear in the
  user path.
- The principal can close with `/council end` in under 30 seconds.
- The principal does not feel like they are manually maintaining the
  ledger.
- A fresh agent can read `/council` and answer:
  - what survived
  - what was rejected
  - what remains unresolved
  - what not to relitigate
  - what would reopen the decision

## 1. Setup

```bash
pnpm install
cp .env.example .env.local
# Edit DATABASE_URL and TEST_DATABASE_URL.

pnpm db:migrate

pnpm council:setup --email you@example.com
pnpm council:doctor
```

`council:setup` applies the idempotent `entry_kind.note` enum extension
outside Drizzle's transaction-managed migration flow, then ensures the
principal user row exists.

Leave the API bridge running:

```bash
pnpm council:api
```

## 2. Claude Code Window

Install the slash command:

```bash
mkdir -p ~/.claude/commands
pnpm council:print-claude-commands | awk -v H="$HOME" '
  /^=== FILE: /  { path = substr($0, 11); sub(/^~/, H, path); next }
  /^=== END FILE$/ { path = ""; next }
  path           { print > path }
'
```

Configure the Council MCP server for Claude Code:

```bash
claude mcp add -s user \
  -e DATABASE_URL="postgresql://user:password@localhost:5432/council" \
  -e COUNCIL_PRINCIPAL_EMAIL="you@example.com" \
  -e COUNCIL_MCP_AGENT_LABEL="claude-code" \
  -e COUNCIL_API_BASE_URL="http://127.0.0.1:3000" \
  council -- bash -lc 'cd /absolute/path/to/council-protocol && exec pnpm council:mcp'
```

Install `CLAUDE.md` in the working directory you run councils from
(or globally at `~/.claude/CLAUDE.md`) so Claude stays on-protocol
across every turn of an active council, not only the turn `/council`
was invoked. Without this, Claude is liable to shell out to `jq` or
`python3` to inspect MCP responses on subsequent turns:

```bash
cp /absolute/path/to/council-protocol/CLAUDE.md /your/project/CLAUDE.md
# or, for council rules in every Claude project:
cp /absolute/path/to/council-protocol/CLAUDE.md ~/.claude/CLAUDE.md
```

Restart Claude Code, then set a window id and alias:

```bash
export COUNCIL_WINDOW_ID="claude-pane"
export COUNCIL_API_BASE_URL="http://127.0.0.1:3000"
export COUNCIL_PRINCIPAL_EMAIL="you@example.com"
```

Inside Claude Code:

```text
/council alias claude
```

## 3. Codex CLI Window

Codex does not use `/council` slash commands. It uses MCP tools and
`AGENTS.md`.

Add a Council server to `~/.codex/config.toml`:

```toml
[mcp_servers.council]
command = "bash"
args = [
  "-lc",
  "cd /absolute/path/to/council-protocol && exec pnpm council:mcp"
]

[mcp_servers.council.env]
DATABASE_URL = "postgresql://user:password@localhost:5432/council"
COUNCIL_PRINCIPAL_EMAIL = "you@example.com"
COUNCIL_MCP_AGENT_LABEL = "codex-cli"
COUNCIL_API_BASE_URL = "http://127.0.0.1:3000"
COUNCIL_WINDOW_ID = "codex-pane"
```

Copy or reference the repository `AGENTS.md` from the project where
Codex is running. Restart Codex, then verify:

```bash
codex mcp list
```

## 4. Run The Council

In Claude Code:

```text
/council "Should this section become a standalone essay?"
```

Claude should:

1. read the handoff,
2. write any needed `council.note`,
3. contribute with `council.respond`.

In Codex CLI, use natural language:

```text
Use the council MCP server. Read the active council and respond.
```

Codex should read the same Council state, then write either
`council.respond`, `council.challenge`, or `council.note`.

Continue alternating windows as needed. During the meeting, substantive
principal-agent discussion should be mirrored with `council.note`
before the agent replies, so the other window sees it on the next
handoff. When you run `/council`, check the `On-record mirror` block:
`Context notes` should increase as substantive turns are mirrored, and
`Last note` should identify the last principal or agent source. If the
count does not move after a substantive exchange, treat that as a
dogfood failure unless you manually record the missing context.

Close from any agent window:

```text
/council end "The principal's final rationale."
```

`/council end` is the normal closure path. The optional `/close/:id`
page still exists for manual field editing or overrule, but it is not
required for the happy path. The close confirmation should print the
saved memo path under `~/.council/sessions/<project-key>/memo.md`.

## 5. Fresh-Agent Check

Open a third agent window with a new label. In Claude Code, run:

```text
/council
```

In Codex, ask:

```text
Use the council MCP server and read the active council handoff.
```

The handoff should be compact after closure. It should not expand the
full meeting discussion; it should show the survived state.

## 6. Disqualifying Feels

Stop and fix the product if any of these happen:

- The principal has to paste a transcript between agents.
- The principal has to type or inspect a UUID.
- The principal has to inspect JSON or raw MCP output.
- The other agent cannot see substantive context from the first window.
- The `On-record mirror` count does not move after substantive
  principal-agent discussion.
- `/council end` does not close the council.
- `/council end` does not show where the final memo was saved.
- The principal feels like they are maintaining the ledger manually.

## 7. Automated Smoke

Before a release, run:

```bash
pnpm typecheck
pnpm test
pnpm council:dogfood-smoke
```

The smoke run proves the substrate loop still works. The real dogfood
above proves the human-facing loop feels acceptable.
