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

## 2. Install the slash commands

The print scripts emit one or more files in this on-disk-block format:

```text
=== FILE: ~/.claude/commands/council.md
---
description: ...
---
...body...
=== END FILE
```

Pipe the output through this awk extractor to write each block to its
target path (it expands `~` to `$HOME` and creates parent dirs):

```bash
# Claude Code
mkdir -p ~/.claude/commands
pnpm council:print-claude-commands | awk -v H="$HOME" '
  /^=== FILE: /  { path = substr($0, 11); sub(/^~/, H, path); next }
  /^=== END FILE$/ { path = ""; next }
  path           { print > path }
'

# Codex CLI (writes under Codex's installed-plugin cache:
# ~/.codex/plugins/cache/hui-local/council-commands/local)
pnpm council:print-codex-commands | awk -v H="$HOME" '
  /^=== FILE: /  {
    path = substr($0, 11)
    sub(/^~/, H, path)
    dir = path
    sub(/\/[^\/]*$/, "", dir)
    system("mkdir -p \"" dir "\"")
    next
  }
  /^=== END FILE$/ { path = ""; next }
  path           { print > path }
'

# Codex also needs a home-local marketplace rooted at $HOME and an
# enabled plugin entry in ~/.codex/config.toml. The command files
# above are written into Codex's installed-version cache because the
# loader treats cache/<marketplace>/<plugin>/<version>/ as the plugin
# root; writing directly under cache/<marketplace>/<plugin>/ makes
# Codex misread commands/ as a version directory.
mkdir -p ~/.agents/plugins
cat > ~/.agents/plugins/marketplace.json <<'JSON'
{
  "name": "hui-local",
  "interface": { "displayName": "Hui local" },
  "plugins": [
    {
      "name": "council-commands",
      "source": { "source": "local", "path": "./plugins/council-commands" },
      "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
      "category": "Productivity"
    }
  ]
}
JSON
codex plugin marketplace add "$HOME" || true
python3 - <<'PY'
from pathlib import Path
path = Path.home() / ".codex" / "config.toml"
text = path.read_text() if path.exists() else ""
text = text.replace('source = "/home/hui/.codex"', 'source = "/home/hui"')
block = '\n[plugins."council-commands@hui-local"]\nenabled = true\n'
if '[plugins."council-commands@hui-local"]' not in text:
    text = text.rstrip() + block
path.write_text(text)
PY
```

Restart each agent CLI so the new command files are picked up.

For Codex, run `/council-test` first; if it does not print
"Codex council-test command file loaded successfully", do **not** use
`/council` — the plugin path assumption is wrong and the real command
will fail silently. (See `scripts/print-codex-commands.ts` for the
recovery procedure.)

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
# → Bridge writes the summarize directive; the addressed agent
#   synthesizes a memo via council.memo and proposes closure via
#   council.propose_close. The response carries closeUrl; the agent
#   prints `http://127.0.0.1:3000/close/<id>`.

# Hui opens that URL in a browser, edits the prefilled fields if he
# wants, and clicks Approve closure. < 30 seconds.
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
