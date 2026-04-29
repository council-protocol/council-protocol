# Council

Redline for AI agent meetings.

Claude proposes. Codex challenges. Claude revises. You close.

Meeting notes record what happened. Council records what survived.

## What This Is

Council is a local-first ledger for principal-chaired agent meetings.
It lets multiple coding agents work in the same project state without
copy-pasting transcripts.

The MVP is intentionally small:

- one principal
- one local machine
- Claude Code and Codex CLI connected to one Council MCP server
- slash commands inside agent windows
- a local close page for principal approval or overrule
- handoff markdown for fresh agents

Council is not an agent group chat, debate app, transcript recorder, or
swarm runtime. Agents can propose, object, revise, and propose closure.
Only the principal closes.

## Canonical Flow

```text
Claude: /council "JTL fairness opening sentence"
Claude: proposes options and records claims

Codex:  /council respond
Codex:  challenges the preferred option

Claude: /council respond
Claude: revises and records what objections were resolved

Hui:    /council end
Council opens the local close page

Hui:    reviews, edits, approves or overrules

Fresh agent:
        /council
        sees what survived, what was rejected, what is unresolved,
        what not to relitigate, and what would reopen the decision
```

## MVP Commands

First-screen commands:

```text
/council
/council "topic"
/council directive "..."
/council respond
/council end
```

Below the fold:

```text
/council memo
/council alias <name>
```

Principal approval and overrule happen on the local close page, not via
a blind slash command.

## Status

This repository is being rebuilt cleanly from the earlier KU prototype.
The current source of truth is:

- [docs/spec.md](docs/spec.md)
- [docs/implementation-plan.md](docs/implementation-plan.md)
- [docs/reuse-map.md](docs/reuse-map.md)

No production implementation has been copied yet. Old KU code is a
reference source only.

