# CLAUDE.md

Project-level guidance for Claude Code working in this repository or
in any project that uses the `council` MCP server.

This file is the Claude Code counterpart to `AGENTS.md` (which is for
Codex). The same protocol applies to both. The reason it lives in two
places is that the two clients load extension files differently:
Claude Code reads `CLAUDE.md` from the project root and
`~/.claude/CLAUDE.md` globally; Codex reads `AGENTS.md`. Keep both in
sync if you edit one.

The slash command body at `~/.claude/commands/council.md` only loads
into the system prompt for the turn `/council` is invoked. Subsequent
turns in the same active council lose those rules unless this file
re-establishes them.

## Council MCP

When this project is using the `council` MCP server, **always** route
state queries and writes through that server rather than guessing,
asking for a UUID, or shelling out.

**Public tools** (namespace `council.*`):

- `council.handoff` — read state-projection markdown for the active
  project. `projectId` is **optional**; if omitted, the server falls
  back to `~/.council/current-project`. **The result is already
  rendered markdown — read it inline. Do not pipe it through any
  other tool.**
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
- `council.memo` — append a `kind='memo'` snapshot. Never creates or
  mutates a decision row.
- `council.note` — append a `kind='note'` context-share. Mirror
  substantive principal turns through this tool. Use `agent_utterance`
  only for substantive agent replies that are not already persisted as
  `respond` / `challenge` / `revise` / `memo` / `propose_close`.
  Body required, claims NOT required. Recommended `structuredJson`
  fields: `note_type ∈ {principal_context, agent_utterance}`,
  `speaker_alias`, optional `relevance ∈ {context, decision_relevant}`.
- `council.propose_close` — agent-side proposal only. Writes
  `agent_provisional`; never `principal_approved`.
- `council.end` — principal-requested normal closure for clients
  without slash commands. Call it only when the principal explicitly
  writes `council end` or `/council end` in the current turn. Do not
  call it autonomously; agent consensus still uses
  `council.propose_close`.

For state-changing tools, `projectId` may also be omitted; the server
resolves it from `~/.council/current-project`.

## Hard rules — these persist across the entire active council

These rules apply in every turn while a council is active, not only
during the turn that invoked `/council`.

- **Do not shell out to `python3`, `jq`, `awk`, `grep`, or similar to
  inspect or pretty-print MCP tool responses.** `council.handoff`
  returns the rendered markdown the principal will see. Read it
  inline. Bash is reserved for the bridge POST that the slash command
  performs and for principal-instructed file edits — not for parsing
  your own tool output. (Disqualifying-feel rule per spec §12.)
- **Council active = agent on-record.** While a council is active,
  record substantive turns before you send your final reply. (After
  the final reply your turn is over and you cannot call tools — so
  any mirroring must happen before the user sees your text.)
  - When the principal communicates substantive content, call
    `council.note` first with `note_type='principal_context'`,
    recording what they said.
  - If this turn will call `council.respond`, `council.challenge`,
    `council.revise`, `council.memo`, or `council.propose_close`,
    that structured entry is your on-record reply. Do NOT also write
    an `agent_utterance` note for the same content.
  - Use `council.note` with `note_type='agent_utterance'` only when
    your final reply is substantive but you are not writing another
    structured council entry in this turn.
  - Skip notes for trivial turns ("ok", "continue", "yes that one")
    and for tool-call mechanics. Notes are a meeting transcript, not a
    chat log.
- **Keep council tool arguments compact.** Codex and Claude may display
  MCP tool arguments in their UI. For `respond` / `challenge` /
  `revise` / `memo` / `propose_close`, write only the durable ledger
  state: short `body`, tight `bodySummary` when useful, and a small
  claims/options list. Put detailed explanation in your final reply,
  not inside the tool arguments.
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

Slash command install (Claude Code):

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
