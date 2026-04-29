---
title: "Reuse Map From KU Prototype"
status: "reference for implementation"
---

# 0. Purpose

This repo is a clean Council implementation. The old KU repo is a
reference source, not the product surface.

Old repo:

```text
/home/hui/claude/set/ku-mvp
```

# 1. Reuse

Reuse concepts and code only where they match the new Council spec.

## Database And Schema

Likely reusable:

```text
drizzle/
lib/db/schema.ts
tests/mvp-c1-substrate.test.ts
```

Keep:

- project / entry / decision shape
- principal_approved requires principal actor
- same-project reference checks
- do_not_relitigate
- what_would_reopen
- project key/idempotency

Do not keep public KU naming.

## Auth And Agent Identity

Likely reusable:

```text
lib/mcp/auth.ts
lib/protocol/agent.ts
lib/web/principal-context.ts
```

Keep:

- delegate vs principal actor kind
- per-agent label for Claude Code vs Codex CLI

Change:

- public env vars become `COUNCIL_*`
- window id is persisted as `structuredJson.window_id`, not as a new
  agent_identity row
- local aliases live in `~/.council/aliases.json`

## Handoff

Likely reusable:

```text
lib/mcp/tools/handoff.ts
tests/mcp-handoff-markdown.test.ts
```

Keep:

- state projection, not recent-entry summary
- markdown rendering
- principal_approved state source preference
- do-not-relitigate carry-forward

Change:

- public tool name becomes `council.handoff`
- render human-readable C1/O1/R1/D1 labels
- render window aliases from `structuredJson.window_id`

## Entries And Decisions

Likely reusable:

```text
lib/mcp/tools/entries.ts
lib/mcp/tools/decisions.ts
tests/mvp-c2-verbs.test.ts
```

Keep handler logic where useful.

Wrap as Council-native tools:

```text
council.respond       -> entry submit wrapper
council.challenge     -> review/challenge wrapper
council.revise        -> revision wrapper
council.propose_close -> decision propose wrapper
```

Do not expose `entries.submit`, `entries.list`, `decisions.propose`,
or `decisions.approve` as public MCP tools in Council MVP.

## Command Bridge

Likely reusable:

```text
app/api/command/route.ts
lib/web/command-parser.ts
lib/web/command-handler.ts
lib/web/next-action.ts
scripts/command-templates.ts
scripts/print-claude-commands.ts
scripts/print-codex-commands.ts
```

Change:

- command grammar becomes the Council grammar
- remove generated `pair`, `approve`, `overrule`, `show` commands
- rename Codex plugin from `ku-commands` to `council-commands`
- local state moves from `~/.ku` to `~/.council`
- add `/council alias`

## Close Page

Likely reusable:

```text
app/close/[projectId]/page.tsx
app/close/[projectId]/actions.ts
tests/close-page-overrule.test.ts
```

Keep:

- handoff markdown above form
- prefill latest agent_provisional
- normal vs overrule closure
- full validation path

Change:

- route shape may become `/close/:id`
- principal guard should match Council spec
- public text should say Council, not KU

# 2. Do Not Reuse

Do not bring these into the public repo:

- reading app routes
- reading MCP tools
- KU v0.8/v0.9 public docs
- old design archive in root docs
- fixture scripts as user path
- public `ku.*` tool aliases
- UUID/raw JSON examples in README
- dashboard routes
- project list UI unless dogfood proves it necessary

# 3. Migration Principle

Copy useful code into the clean Council shape.

Do not patch the old KU product into public shape file by file.

