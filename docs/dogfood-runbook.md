# Council dogfood runbook — JTL fairness opening sentence

This runbook walks through the spec §12 dogfood gate end-to-end on a
single laptop. The automated conformance tests (C1–C6, 203/203) cover
substrate guarantees; this runbook is the operational layer that has
to feel right in real terminals.

Pass criteria (spec §12):

- Hui starts the council from an agent window.
- Claude and Codex both contribute through short commands.
- No UUIDs, JSON, or raw MCP calls appear in the user path.
- Principal can close normally or overrule in under 30 seconds.
- Hui does not feel like he is maintaining the ledger manually.
- Fresh agent reads handoff and correctly answers the five state
  questions (what survived, rejected, unresolved, do-not-relitigate,
  what-would-reopen).

## 1. One-time setup

```bash
# Inside the repo root
pnpm install
createdb council               # or any local Postgres database
echo 'DATABASE_URL=postgres://localhost/council' > .env.local

pnpm db:generate
pnpm db:migrate

# Pin the principal email Council uses for /api/command + /close.
mkdir -p ~/.council
echo 'naodaihuang@gmail.com' > ~/.council/principal-email
chmod 600 ~/.council/principal-email
```

Insert the principal's `users` row once (Council does not auto-create
accounts; the email file is the lookup key into a row that must
already exist):

```bash
psql council -c "
  INSERT INTO users (email, tz)
  VALUES ('naodaihuang@gmail.com', 'Asia/Shanghai')
  ON CONFLICT (email) DO NOTHING;
"
```

## 2. Wire the agent windows

### 2a. Claude Code — slash command

Claude Code reads `/<name>` from `~/.claude/commands/<name>.md`.
Install:

```bash
mkdir -p ~/.claude/commands
pnpm council:print-claude-commands | awk -v H="$HOME" '
  /^=== FILE: /  { path = substr($0, 11); sub(/^~/, H, path); next }
  /^=== END FILE$/ { path = ""; next }
  path           { print > path }
'
```

Restart Claude Code so it re-scans the commands directory.

### 2b. Codex CLI — `AGENTS.md` + MCP, NOT slash command

Codex CLI's `/` namespace is a **client-only** control surface
(`/model`, `/status`, `/mcp`, `/review`, ...). It does not route to
plugin-defined slash commands — even OpenAI's own curated plugins
that ship `commands/` directories cannot be triggered as `/<name>`
in the CLI. Earlier dogfood iterations tried to make `/council`
work in Codex via a marketplace plugin; that machinery has been
removed.

Codex relies on two pieces:

1. **`[mcp_servers.council]` in `~/.codex/config.toml`** — boots the
   council MCP server and exposes `council.*` tools to the model.
   Sample (paths absolute so Codex doesn't need the repo as cwd):

   ```toml
   [mcp_servers.council]
   command = "bash"
   args = [
     "-lc",
     "cd /home/hui/claude/set/council-ledger && exec node \
       --import /home/hui/claude/set/council-ledger/node_modules/.pnpm/tsx@4.21.0/node_modules/tsx/dist/loader.mjs \
       /home/hui/claude/set/council-ledger/scripts/council-mcp.ts"
   ]

   [mcp_servers.council.env]
   COUNCIL_API_BASE_URL    = "http://127.0.0.1:3000"
   COUNCIL_MCP_AGENT_LABEL = "codex-cli"
   COUNCIL_PRINCIPAL_EMAIL = "<your-email>"
   DATABASE_URL            = "postgresql://hui:council_local@localhost:5432/council"
   ```

2. **An `AGENTS.md`** that tells Codex when and how to use the
   `council` MCP server. The canonical version lives at
   `council-ledger/AGENTS.md` — copy or reference it from any
   project where you'll dogfood Council.

Restart Codex CLI after editing either file. Verify with:

```bash
codex mcp list
```

`council` should appear in the list.

In Codex you do **not** type `/council`. You ask in natural
language:

```text
Use the council MCP server: read the active council via
council.handoff, then propose your draft via council.respond.
```

The `AGENTS.md` rule makes Codex pick the right server without you
having to spell out tool names every time. The active project
pointer (`~/.council/current-project`) is auto-resolved server-side,
so you never need to paste a UUID.

## 3. Boot the local API server

```bash
pnpm council:api
# Default: http://127.0.0.1:3000
#   POST /api/command   (slash-command bridge)
#   GET  /close/:id     (principal closure page)
```

Leave this terminal running.

## 4. Wire each agent window

Open two more terminals — one running Claude Code, one running Codex
CLI. Each window needs a stable `COUNCIL_WINDOW_ID` so the alias /
addressing logic can tell them apart:

```bash
# In the Claude window:
export COUNCIL_WINDOW_ID="claude-pane"
export COUNCIL_API_BASE_URL="http://127.0.0.1:3000"
export COUNCIL_PRINCIPAL_EMAIL="naodaihuang@gmail.com"

# In the Codex window:
export COUNCIL_WINDOW_ID="codex-pane"
export COUNCIL_API_BASE_URL="http://127.0.0.1:3000"
export COUNCIL_PRINCIPAL_EMAIL="naodaihuang@gmail.com"
```

Set per-window aliases so prompts read natural:

```bash
# Claude window
/council alias claude

# Codex window
/council alias codex
```

## 5. The actual JTL run

```bash
# Hui, in the Claude window
/council "JTL fairness opening sentence"
# → Claude window receives a `session_started` response and the
#   diverge directive: think independently first.
# Claude calls council.handoff, then council.respond with claims.

# Hui, in the Codex window — no transcript pasting
/council respond
# → Codex calls council.handoff (sees Claude's draft), then
#   council.challenge or council.respond with its own claims.

# Hui, in the Claude window again
/council respond
# → Claude reads handoff (now includes Codex's challenges), revises
#   via council.revise, resolving the open blockers.

# Hui closes
/council end
# → Bridge writes an end-check directive. The current agent answers
#   ready_to_end or not_ready_to_end with blockers.
# Hui can then switch to any other active agent window and run:
/council respond
# → That agent sees the same end-check directive and answers readiness.
```

## 6. Verify fresh-agent resume

In a third agent window — never participated in this council — run:

```bash
/council
```

The handoff markdown should answer the five state questions cold. If
any of them comes out as `(none)` when there was a real survived
state, the dogfood gate has not passed.

## 7. What to watch for

Disqualifying feels:

- The user types a UUID anywhere.
- The user pastes a JSON blob between agents.
- The user looks at MCP tool names in the response.
- The principal cannot close or overrule from one screen.
- Closure took longer than 30 seconds because the form was hostile.

Allowed feels (these are dogfood-positive):

- The agent says "standby — directive is for codex" when it isn't
  addressed.
- The agent prints the close URL and the principal clicks it.
- The memo file at `~/.council/sessions/jtl-fairness-opening-sentence/memo.md`
  contains both the survived-state fields AND the handoff snapshot.

## 8. After the dogfood pass

If the gate passes, mark `C6` complete in the implementation plan and
the milestone as shipped. If a step felt wrong, the fix belongs in
spec + tests before shipping any external surface.
