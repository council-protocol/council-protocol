# AGENTS.md

Project-level guidance for AI agents working in this repository,
loaded by Codex CLI (and any other agent client that respects
`AGENTS.md`).

## Council MCP

This repository owns the **`council`** MCP server. When the user asks
about a council, principal closure, proposing closure, a sample meeting
task, or anything that references
`~/.council/current-project`, **always** use the `council` MCP server
rather than guessing or asking for a UUID.

**Public tools** (namespace `council.*`):

- `council.handoff` — read state-projection markdown for the active
  project. `projectId` is **optional**; if omitted, the server falls
  back to `~/.council/current-project`. Returns rendered markdown
  inline; no need to pretty-print further.
- `council.respond` — append a `kind='draft'` entry. `claims` (an
  array of atomic statements you stand behind) is required. Keep
  `body` compact: a ledger summary, not the full prose you will say
  to the principal.
- `council.challenge` — append a `kind='review'` entry. Each item in
  `structuredJson.challenges[]` must have `target_entry_id`,
  `severity ∈ {blocker, medium, nit}`, and non-empty `text`.
- `council.revise` — append a `kind='revision'`. `parentEntryId` and
  non-empty `structuredJson.resolves_entry_ids` are required;
  `resolves_entry_ids` must point at `review`/`import` entries. If
  you are merely converging with another draft, memo, directive, or
  note, use `council.respond` instead.
- `council.memo` — append a `kind='memo'` snapshot. Never creates
  or mutates a decision row.
- `council.note` — append a `kind='note'` context-share. The Council
  active-mode default is "substantive turns are on-record":
  substantive principal turns are mirrored into the ledger, and
  substantive agent replies use `agent_utterance` only when they are
  not already persisted as `respond` / `challenge` / `revise` / `memo`
  / `propose_close`. Body required; claims NOT required. Recommended
  `structuredJson` fields:
  - `note_type: "principal_context" | "agent_utterance"`
  - `speaker_alias`: who said it (`'principal'`, your alias, your
    agent label)
  - `claims?: string[]`: optional bulletization if you're capturing
    discrete points
  - `relevance?: "context" | "decision_relevant"`: hint for whether
    this note should sway closure (`decision_relevant`) or just
    keep the other window in sync (`context`)
- `council.propose_close` — agent-side proposal only. Writes
  `agent_provisional`; never `principal_approved`.
- `council.end` — principal-requested normal closure for clients
  without slash commands. Call it only when the principal explicitly
  writes `council end` or `/council end` in the current turn. Do not
  call it autonomously; agent consensus still uses
  `council.propose_close`.

For state-changing tools `projectId` may also be omitted; the server
resolves it from `~/.council/current-project`.

## Hard rules

- **Council active = agent on-record.** While a council is active,
  record substantive turns before you send your final reply. (After
  the final reply your turn is over and you can no longer call tools
  — so any mirroring must happen before the user sees your text.)
  - When the principal says something substantive in your window
    (a new constraint, a correction, an observation that should
    shape the discussion), call `council.note` first with
    `structuredJson.note_type='principal_context'`, recording what
    they said.
  - If this turn will call `council.respond`, `council.challenge`,
    `council.revise`, `council.memo`, or `council.propose_close`,
    that structured entry is your on-record reply. Do NOT also write
    an `agent_utterance` note for the same content.
  - Use `council.note` with `structuredJson.note_type='agent_utterance'`
    only when your final reply is substantive but you are not writing
    another structured council entry in this turn. The other window can
    only see what's in the ledger; this is the fallback path for
    substantive discussion that otherwise would not be persisted.
  - Skip notes for trivial turns ("ok", "continue", "yes that one")
    and for tool-call mechanics. Notes are a meeting transcript, not
    a chat log.
- **Keep council tool arguments compact.** Codex and Claude may display
  MCP tool arguments in their UI. For `respond` / `challenge` /
  `revise` / `memo` / `propose_close`, write only the durable ledger
  state: short `body`, tight `bodySummary` when useful, and a small
  claims/options list. Put detailed explanation in your final reply,
  not inside the tool arguments.
- **Read tool responses inline.** `council.handoff` returns the
  rendered markdown the principal will see — do not pipe it through
  `python3` / `jq` / `awk`. Doing so leaks tool names and JSON into
  the transcript and breaks spec §12 ("user looks at MCP tool names
  in the response" is a disqualifying feel).
- **Never approve closure as a delegate.** The substrate's DB CHECK
  refuses any `principal_approved` row whose `actor_kind != 'principal'`.
  `/council end`, `council.end` (only when the principal explicitly
  writes `council end` in the current turn), and the close page
  (`/close/:id`) are the only legitimate closure paths.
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
