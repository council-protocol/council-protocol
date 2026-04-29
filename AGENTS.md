# AGENTS.md

Project-level guidance for AI agents working in this repository,
loaded by Codex CLI (and any other agent client that respects
`AGENTS.md`).

## Council MCP

This repository owns the **`council`** MCP server. When the user asks
about a council, an end check, proposing closure, the `JTL fairness
opening sentence` task, or anything that references
`~/.council/current-project`, **always** use the `council` MCP server
rather than guessing or asking for a UUID.

**Public tools** (namespace `council.*`):

- `council.handoff` — read state-projection markdown for the active
  project. `projectId` is **optional**; if omitted, the server falls
  back to `~/.council/current-project`. Returns rendered markdown
  inline; no need to pretty-print further.
- `council.respond` — append a `kind='draft'` entry. `claims` (an
  array of atomic statements you stand behind) is required.
- `council.challenge` — append a `kind='review'` entry. Each item in
  `structuredJson.challenges[]` must have `target_entry_id`,
  `severity ∈ {blocker, medium, nit}`, and non-empty `text`.
- `council.revise` — append a `kind='revision'`. `parentEntryId` and
  non-empty `structuredJson.resolves_entry_ids` are required;
  `resolves_entry_ids` must point at `review`/`import` entries.
- `council.memo` — append a `kind='memo'` snapshot. Never creates
  or mutates a decision row.
- `council.propose_close` — agent-side proposal only. Writes
  `agent_provisional`; never `principal_approved`.

For state-changing tools `projectId` may also be omitted; the server
resolves it from `~/.council/current-project`.

## Hard rules

- **Read tool responses inline.** `council.handoff` returns the
  rendered markdown the principal will see — do not pipe it through
  `python3` / `jq` / `awk`. Doing so leaks tool names and JSON into
  the transcript and breaks spec §12 ("user looks at MCP tool names
  in the response" is a disqualifying feel).
- **Never approve closure as a delegate.** The substrate's DB CHECK
  refuses any `principal_approved` row whose `actor_kind != 'principal'`.
  `/council end` (typed by the principal in any agent window) and the
  close page (`/close/:id`) are the only legitimate closure paths.
- **No cross-window routing hints.** The principal controls turn-
  taking. Do not tell the principal "→ Claude" or "→ Codex"; they
  switch windows themselves.

## Project entry point

Server boot for development:

```bash
pnpm council:api        # the /api/command + /close/:id HTTP bridge on :3000
pnpm council:mcp        # the council MCP server (spawned per-agent by clients)
```

Slash command install (Claude Code only — Codex consumes this file
via natural language + MCP):

```bash
mkdir -p ~/.claude/commands
pnpm council:print-claude-commands | awk -v H="$HOME" '
  /^=== FILE: /  { path = substr($0, 11); sub(/^~/, H, path); next }
  /^=== END FILE$/ { path = ""; next }
  path           { print > path }
'
```

Tests:

```bash
pnpm typecheck
pnpm test
```
