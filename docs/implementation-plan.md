---
title: "Council MVP Implementation Plan"
status: "ready for Claude implementation"
---

# 0. Rule

Build the smallest vertical slice that proves the canonical demo.

Do not polish README, npm packaging, remote rooms, dashboards, or
internal elegance before the JTL dogfood passes.

# 1. Milestones

## C0 - Repo Bootstrap

Goal: create a runnable TypeScript app with tests.

Deliverables:

- `package.json`
- TypeScript config
- test runner
- formatter/linter if cheap
- local env sample
- minimal DB wiring

Acceptance:

- `pnpm test` runs
- `pnpm typecheck` runs

## C1 - Core Ledger

Goal: persist the small state model.

Deliverables:

- schema for project, entry, decision
- user/agent identity support
- principal/delegate actor kind
- DB constraints for principal_approved
- validation helpers

Acceptance:

- delegate cannot write principal_approved
- same-project references are enforced
- decisions preserve do-not-relitigate and what-would-reopen

## C2 - Council MCP Tools

Goal: expose the public agent API.

Tools:

```text
council.handoff
council.respond
council.challenge
council.revise
council.propose_close
```

Acceptance:

- no public tool name starts with `ku.`
- no principal-only operation is registered as an MCP tool
- actor label distinguishes Claude Code and Codex CLI

## C3 - Handoff Renderer

Goal: make `/council` visibly useful.

Deliverables:

- handoff state projection
- markdown renderer
- human-readable IDs: C1/O1/R1/D1
- alias-aware actor display

Acceptance:

- fresh agent can answer five state questions from handoff
- UUIDs do not appear in canonical markdown

## C4 - Command Bridge

Goal: make slash commands work from agent windows.

Commands:

```text
/council
/council "topic"
/council directive "..."
/council respond
/council memo
/council alias <name>
/council end
```

Deliverables:

- `/api/command`
- parser
- command handler
- current project pointer at `~/.council/current-project`
- alias file at `~/.council/aliases.json`
- Claude Code command installer
- Codex command installer

Acceptance:

- `/council` with no active council prints the fixed no-active message
- `/council "topic"` creates active council
- `/council respond` must persist structured state
- `/council memo` cannot mutate principal_approved
- `/council alias` writes only local alias config

## C5 - Close Page

Goal: make principal closure real.

Route:

```text
/close/:id
```

Deliverables:

- principal local guard
- handoff markdown above form
- prefill latest agent_provisional
- editable closure fields
- normal approval
- overrule approval
- principal-closure validation path

Acceptance:

- delegate cannot approve
- close page turns agent_provisional into principal_approved
- what-would-reopen is required
- overrule is visible in audit trail

## C6 - Dogfood

Goal: run the real task.

Task:

```text
JTL fairness opening sentence council
```

Acceptance:

- Hui starts from Claude Code
- Codex responds without pasted transcript
- Claude revises from handoff
- Hui closes in under 30 seconds
- fresh agent reads `/council` and explains what survived
- Hui does not feel like he is maintaining the ledger manually

# 2. Implementation Rules

- Do not copy old KU files wholesale unless they match this repo shape.
- Prefer small adapters over protocol redesign.
- Do not expose `ku.*`.
- Do not expose principal-only operations as MCP tools.
- Do not add a dashboard.
- Do not add remote room code.
- Do not add npm packaging before dogfood.
- Keep README short until the demo exists.

# 3. Suggested Order For Claude

1. Bootstrap package + tests.
2. Port minimal DB/schema/auth from old KU.
3. Implement Council MCP server with five public tools.
4. Implement handoff projection and markdown.
5. Implement `/api/command` and slash command installers.
6. Implement `/close/:id`.
7. Add conformance tests.
8. Run JTL dogfood.

