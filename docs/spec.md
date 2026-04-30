---
title: "Council MVP Spec"
status: "accepted for MVP implementation"
---

# 0. One Sentence

Council lets a principal convene AI agents, preserve dissent, and close
decisions.

Core line:

> Meeting notes record what happened. Council records what survived.

README headline:

```text
Council

Redline for AI agent meetings.

Claude proposes. Codex challenges. Claude revises. You close.
```

# 1. Product Boundary

Council is a principal-chaired meeting ledger for AI agents.

It is not:

- an AI group chat
- meeting minutes
- a model debate app
- consensus voting
- an agent swarm runtime
- autonomous agent governance

Council's model:

```text
Agents can propose, object, revise, and propose closure.
The principal can direct, approve, or overrule.
Agent consensus is never principal closure.
```

# 2. Single-Machine MVP

In scope:

- one principal
- one local machine
- Claude Code and Codex CLI connected to one Council MCP server
- local database
- slash commands inside agent windows
- local HTTP command bridge
- local close page for principal review
- handoff markdown for current state

Out of scope:

- remote rooms and join codes
- team auth
- multi-principal workspaces
- public decision cache
- automatic cross-window dispatch
- transcript capture
- reasoning graph
- chat UI
- dashboard

UX reality:

```text
Council does not wake another agent window.
The principal switches windows and types the next short command.
```

Alpha limits:

- Agent on-record mirroring is prompt discipline, not substrate
  enforcement. `council.note` exists, and prompts instruct agents to
  use it before replying. A missed mirror is not auto-repaired by the
  substrate, but active handoff renders an `On-record mirror` heartbeat
  with the note count and latest note source so the degradation is
  visible.
- The memo file at `~/.council/sessions/<project-key>/memo.md` has no
  index or browser in MVP. `/council end` prints the saved memo path.
- Only one active council is tracked per machine via
  `~/.council/current-project`.
- Overrule is intentionally off the first-screen command path; it is
  available through the optional close page.
- Codex has no project-defined `/council` slash command. It participates
  through MCP tools plus natural-language instruction.

# 3. Canonical Demo

```text
1. the principal opens Claude Code.
2. the principal types: /council "sample default rate limit policy"
3. Claude starts the council, calls handoff, and submits options.
4. the principal switches to Codex CLI and asks (natural language):
   "use the council MCP: read the council and respond."
5. Codex reads the handoff, challenges Claude's preferred option, and records dissent.
6. the principal switches back to Claude and types: /council respond
7. Claude revises, declares which challenges it resolved, and proposes a surviving cut.
8. the principal types: /council end "principal rationale"
9. The bridge writes principal_approved closure, prefilling from the
   latest agent_provisional. The active-project pointer is cleared.
10. (Optional) If the principal wants to edit fields or mark overrule, the principal opens
    the close page from a browser; otherwise the council is closed.
11. A fresh agent later types /council (Claude) or asks Codex to call
    council.handoff, and sees what survived after closure.
```

The demo fails if the principal sees UUIDs, JSON, raw tool calls, fixture
scripts, or database commands.

Note: the two clients are intentionally **asymmetric**. Claude Code
ships user-defined `/<name>` slash commands as a first-class
extension point; Codex CLI's `/` is a client control surface that
does not route to plugin-defined commands. Codex therefore relies on
its `[mcp_servers.council]` config plus an `AGENTS.md` rule (see
`council-protocol/AGENTS.md`) and natural-language prompts. Both
clients ultimately write through the same `council.*` MCP tools and
the same substrate guards.

# 4. Human Commands

Canonical public commands are namespaced:

```text
/council <verb>
```

No top-level `/show`, `/approve`, `/overrule`, `/directive`, `/memo`,
or `/respond` in the public product.

First-screen commands:

```text
/council                         show current status / handoff
/council "..."                   start a council
/council directive "..."         principal steering instruction
/council respond                 current agent contributes
/council end                     principal closes the council
```

Below the fold:

```text
/council memo                    current agent summarizes progress and persists it
/council alias <name>            local window display name
```

Do not expose separate public commands for:

```text
approve
overrule
status
close
join
diverge
converge
address
summarize
```

Mapping:

```text
start           -> /council "topic"
directive       -> /council directive "..."
status/show     -> /council
approve         -> /council end
overrule        -> optional close page before closure, not the happy path
close           -> implied by /council end
memo            -> /council memo
alias           -> local window display name; does not write the ledger
join            -> v2 remote rooms, not MVP
diverge/etc.    -> natural-language directive content
```

# 5. Command Semantics

## 5.1 `/council "..."`

Starts a local Council session.

If a council is already active, refuse ambiguity:

```text
An active council exists: <key>.
Run /council end to finalize it before starting a new one.
To switch context manually, edit ~/.council/current-project.
```

Behavior:

- infer/create a readable project key
- create project with moderated council pattern
- write principal directive asking agents to think independently first
- update local current-project pointer
- return next action for the current agent

## 5.2 `/council respond`

Current agent contributes to the active council.

`respond` is not free chat. It must produce at least one structured
state change:

- claim
- objection/challenge
- amendment/revision
- proposed closure

If no structured ledger entry is produced, the command fails.
The tool payload should be concise. `body` is a durable ledger summary,
not the agent's full prose reply; detailed explanation belongs in the
agent's final reply after the tool call. This keeps Codex/Claude tool
call displays readable when clients show MCP arguments.
`council.revise` is only the right state change when resolving explicit
`review`/`import` objections. Ordinary convergence with another draft,
memo, directive, or note should be persisted with `council.respond`
instead, not by first attempting a rejected revision.

## 5.3 `/council directive "..."`

Writes a principal directive into the active council.

Directive effects:

- record the principal's instruction
- update next-action guidance
- do not create agent claims by itself
- do not close the council

## 5.4 `/council memo`

Asks the current agent to summarize the council so far and persist the
summary as a memo entry.

It must not be timeline minutes. It should summarize:

- current topic
- surviving points
- rejected branches
- unresolved objections
- do-not-relitigate candidates
- current cut, if any
- what would reopen, if already known
- suggested next step

Memo entries are advisory. They cannot create or mutate
principal_approved state.

## 5.5 `/council alias <name>`

Gives the current terminal window/pane a local display name.

Behavior:

- resolve the current local window id
- write the mapping to `~/.council/aliases.json`
- do not write a project entry
- do not change permissions
- do not change canonical agent identity
- persist window id on entries as `structuredJson.window_id`
- do not create per-window `agent_identity` rows

Window id resolution:

```text
1. COUNCIL_WINDOW_ID, if set
2. WT_SESSION, when running under Windows Terminal
3. tty/session fallback where available
4. otherwise refuse and tell the user to set COUNCIL_WINDOW_ID
```

Display joins:

```text
entry.structuredJson.window_id -> ~/.council/aliases.json -> display alias
```

Self-identity surfacing:

- every slash-command body must resolve the current window id before it
  calls `/api/command`
- if an alias exists, inject it into the agent prompt/context before the
  command's substantive instruction
- `/council` and `/council respond` must show the current viewer identity
  near the top of their response:

```text
You are: <alias or agent label>
Current council: <project key>
Addressed to: <alias list or everyone>
Your action: <respond | standby | synthesize | close | none>
```

If the latest principal directive is addressed to another alias, the
current agent must not act as if it was addressed. It should simply
report that the directive is for `<alias>` and stand by.

The latest directive controls `isAddressed` and `requestedAction`, but
active handoff must also render a bounded recent directive stack. A
follow-up directive must not make the immediately prior principal
instruction disappear from the default view.

## 5.55 `/council note "..."` and `council.note`

Lightweight context-share for cross-window awareness. Council is a
ledger, not a chat transcript — but during an active meeting the
principal still needs the OTHER window to see what happened in this
window without repeating themselves.

Behavior:

- `/council note "X is the key constraint"` (principal types this in
  any agent window) writes a `kind='note'` entry directly with
  `actor_kind='principal'` and `note_type='principal_context'`
- agents call `council.note` via MCP. Any mirroring happens BEFORE
  the final reply, because once an agent ends its turn it can no
  longer call tools
- principal context remains mirrored through `council.note`:
  - FIRST with `note_type='principal_context'`, recording substantive
    principal input
- agent output is recorded exactly once:
  - if the turn calls `council.respond`, `council.challenge`,
    `council.revise`, `council.memo`, or `council.propose_close`, that
    structured entry is the agent's on-record reply; do not duplicate
    it with `note_type='agent_utterance'`
  - use `note_type='agent_utterance'` only when the agent's final reply
    is substantive but no other structured council entry is written in
    that turn
- body is required; claims are NOT — notes are intentionally lighter
  than respond
- active handoff always renders an "On-record mirror" heartbeat:
  note count + latest note source
- active handoff renders a bounded latest-note window in a "Recent
  context" section, separate from the must-read selection so
  context-shares don't get lost without blowing up the agent context.
  Full notes are available only with `purpose='audit'`
- post-closure handoff omits notes entirely (compaction §9.1)
- notes never create or mutate a decision row

Convention for `structuredJson`:

```text
note_type: "principal_context" | "agent_utterance"
speaker_alias: <alias / 'principal' / agent label>
claims?: string[]
relevance?: "context" | "decision_relevant"
```

The "agent reply is on-record" default is enforced at the prompt
layer (AGENTS.md + slash-command body), not the substrate. Trivial
turns ("ok", "continue") and tool-call mechanics are NOT mirrored.

## 5.6 `/council end`

Records principal_approved closure directly. The chair said "end" from
a localhost-trusted agent window with the principal email — that is
the same trust level the close page uses, so no separate web round
trip is required to commit.

Behavior:

- prefill closure fields from the latest agent_provisional decision
  if one exists, else from the handoff state-projection
- `whatWouldReopen` falls back to `final_no_reopen` so the principal
  isn't forced to type one to close
- optional `note` becomes the decision's `rationale`
- `closure_type` defaults to `normal`; overrule is reachable only
  through the close page (kept intentionally rare)
- best-effort write `~/.council/sessions/<projectKey>/memo.md`
- clear the active-project pointer so the next `/council "..."`
  starts cleanly

The DB CHECK (`decision_principal_approval_requires_principal_actor`)
still enforces `actor_kind='principal'` on the row. Delegate agents
calling `council.propose_close` continue to write only
`agent_provisional` (Spec §11 #1 / #2 unchanged).

If no meaningful entries exist, refuse with:

```text
No council state to close yet.
Ask the current agent to contribute first:
/council respond
```

## 5.7 `/council`

Renders handoff markdown in the current agent window.

If no council is active:

```text
No active council. Type /council "<topic>" to start.
```

It must answer:

- what survived
- what was rejected
- what remains unresolved
- what not to relitigate
- what would reopen
- whether the council is awaiting principal ruling

# 6. Council State Machine

```text
active
  agents may respond, challenge, revise, and memo
  principal may issue directives

awaiting_principal_ruling
  produced by council.propose_close
  an agent has proposed closure
  agents may not convert proposal to approval
  principal can close via /council end, council.end, or close page

closed
  principal_approved decision exists
  handoff uses principal_approved as state source
  agents may read handoff; reopening requires a new principal action
```

Load-bearing transitions:

```text
/council "topic"  -> active
/council end      -> closed
council.end       -> closed
council.propose_close -> awaiting_principal_ruling
close page submit -> closed
```

# 7. MCP Tool Surface

Public namespace:

```text
council.*
```

Only public MCP tools in MVP:

```text
council.handoff
council.respond
council.challenge
council.revise
council.memo
council.note
council.propose_close
council.end
```

`council.memo` is the agent's persistence path for the §5.4 summary
(canonical memo entry; `kind=memo`). It is not closure — it cannot
create or mutate a decision row. Principal closure happens through the
local command bridge (`/council end`), `council.end` when the
principal explicitly types `council end` in an MCP-only client, or the
optional close page.

`council.note` is the agent's context-share path (§5.55). It writes
`kind=note`, requires only a body, and never mutates decisions.
Agents are expected (per `AGENTS.md` + slash-command body) to mirror
substantive principal turns through this tool while a council is active,
so cross-window awareness doesn't depend on the principal repeating
themselves. Agent replies should use `note_type='agent_utterance'` only
when they are not already persisted as a structured entry such as
`council.respond`, `council.challenge`, `council.revise`,
`council.memo`, or `council.propose_close`.

`council.revise` is intentionally narrower than "I changed my mind":
its `resolves_entry_ids` values must point at explicit `review` or
principal-mediated `import` entries. When an agent is simply converging
with another draft/memo/directive/note, it should call
`council.respond` with the converged position instead.

Broad principal-only operations are not exposed as MCP tools. Council
creation and directives flow through the local HTTP command bridge
(`/api/command`). Normal closure usually flows through `/council end`.
For clients without slash commands, `council.end` is the narrow MCP
bridge for the principal's explicit `council end` instruction; agents
must not call it autonomously. Manual field editing and visible
overrule flow through the optional close page.

There is no public MCP `council.start` in MVP.

No public legacy tool aliases in the clean open-source MVP.

# 8. Data Model

Core tables:

```text
project
entry
decision
```

Identity tables may exist outside this core for users and agents.

Entry kinds:

```text
directive
draft/response
review/challenge
revision/amendment
memo
import
note          (cross-window context share; not state-changing)
```

Decision kinds:

```text
agent_provisional
principal_approved
```

Closure fields:

```text
endorsed points
rejected points
unresolved points
do-not-relitigate
current cut
what would reopen
rationale
closure type: normal | overrule
```

Load-bearing constraints:

- state-changing entries require non-empty claims or equivalent payload
- challenges target specific entries or claims
- revisions declare what they resolve
- principal_approved requires principal actor
- overrule is visible in the audit trail
- do-not-relitigate and what-would-reopen carry forward in handoff

Internal IDs may be UUIDs. Rendered labels in user and agent-facing
markdown must be human-readable:

```text
C1, C2   claims
O1, O2   objections/challenges
R1, R2   revisions/amendments
D1       decisions
```

The canonical user path must never expose UUIDs.

# 9. Handoff

Handoff is a state projection, not a transcript summary.

Council is pull, not push. It does not wake other agent windows. Each
agent pulls the current council state when the principal runs `/council`
or `/council respond` in that window.

It must include:

- current project/session identity
- viewer identity:
  - canonical agent label
  - window id, if available
  - alias resolved from `~/.council/aliases.json`, if set
  - whether the current viewer is addressed by the latest directive
- recent directives:
  - newest first
  - bounded in normal active handoff
  - full list only in `purpose='audit'`
  - omitted after principal-approved closure
- current status
- state source: agent_provisional or principal_approved
- endorsed points
- rejected points
- unresolved points
- open challenges
- do-not-relitigate
- current cut
- what would reopen
- must-read entries
- recent notes used by the mirror heartbeat
- next suggested action

It must not be:

```text
the most recent N entries summarized
```

Expected pack shape includes:

```ts
type HandoffViewer = {
  agentLabel: string | null;
  windowId: string | null;
  alias: string | null;
  isAddressed: boolean;
  requestedAction: string | null;
};

type HandoffPack = {
  projectId: string;
  projectKey: string;
  purpose: "review" | "revise" | "respond" | "resume" | "audit" | "close";
  status: "active" | "awaiting_principal_ruling" | "closed";
  projectStatus: string;
  viewer: HandoffViewer;
  stateSource: "none" | "agent_provisional" | "principal_approved";
  endorsedPoints: string[];
  rejectedPoints: string[];
  unresolvedPoints: string[];
  openChallenges: unknown[];
  doNotRelitigate: string[];
  currentCut: string | null;
  whatWouldReopen: string | null;
  mustReadEntries: unknown[];
  recentDirectives: unknown[];
  recentNotes: unknown[];
  contextNoteCount: number;
  entries: unknown[];
  decisions: unknown[];
  archivedEntryCount: number;
};
```

## 9.1 Compaction by state-projection

Active council context should be rich. Closed council handoff should be
compact.

Render behavior by `stateSource`:

```text
none
  Render a bounded recent directive stack, must-read entries, and a
  bounded latest context-note window.
  Render the On-record mirror heartbeat, including note count and
  latest note source.
  The council is still forming; do not hide the fact that context
  exists, but do not expand the full transcript by default.

agent_provisional
  Render the proposed closure first, then focused entries/memo context
  needed for principal review or agent revision.
  Render the On-record mirror heartbeat, a bounded recent directive
  stack, and a bounded latest context-note window.
  The council is still open or awaiting principal ruling.

principal_approved
  Render only the survived-state projection by default:
    - endorsed points
    - rejected points
    - unresolved points
    - do-not-relitigate
    - current cut
    - what would reopen
    - final memo pointer, if any
  Do NOT expand entries by default after closure.
  `entries[]` should be empty in the default structured response, and
  `decisions[]` should contain only the final ruling. Full discussion
  rows are available only for audit/debug mode (`purpose='audit'` or
  an explicit include-full-log option).
```

This is the core context rule:

```text
During the meeting, agents see focused council state by default and may
request audit mode for the full structured discussion.
After closure, future agents inherit the compact survived state by default.
```

# 10. Local Web Surface

The optional visual web page in MVP:

```text
/close/:id
```

`/council end` is the canonical closure path (§5.6). The close page
exists for the case where the principal wants to **edit prefilled
fields before recording** or **mark the closure as overrule**. Both
paths share the same submission core (`submitClose`) and write the
same principal_approved row, so the substrate guarantees are
identical.

Required behavior (when the principal does open the page):

- cross-principal guard
- principal-only local session token or equivalent local guard
- show current handoff markdown above form
- prefill from latest agent_provisional decision
- allow principal edits
- support normal closure and visible overrule closure
- require what-would-reopen
- call the same principal-closure validation path
- best-effort write a final memo file:

```text
~/.council/sessions/<projectKey>/memo.md
```

The memo file should be state-oriented, not timeline minutes. It should
include the principal-approved closure fields, final memo/proposed
closure context, and enough metadata to identify the council. Failure to
write this file must not block principal closure; the command bridge or
close page should surface a warning after the decision is saved.

Agents cannot approve through MCP and cannot call close-page approval
endpoints as delegates. The DB CHECK enforces this regardless of which
closure path (CLI or web) the principal uses.

# 11. Conformance Tests

Minimum automated tests:

1. Delegate cannot write principal_approved closure.
2. Agent consensus cannot become principal closure.
3. `/council end` and `council.end` write a principal_approved
   decision directly, defaulting closure_type to normal and prefilling
   from the latest agent_provisional.
4. `/council end` and `council.end` clear
   `~/.council/current-project` after closure.
5. Close page can record normal closure and visible overrule closure
   when the principal chooses to edit fields before committing.
6. Handoff includes do-not-relitigate and what-would-reopen after closure.
7. Fresh agent resume can answer the five state questions.
8. Claude and Codex actor labels are distinct.
9. `buildCouncilMcpServer` registers no public legacy tool aliases.
10. `/council respond` with no structured state change is rejected.
11. `/council memo` cannot create or mutate principal_approved closure.
12. `/council alias <name>` writes only local alias configuration and
    does not create a project entry or decision.
13. `council.handoff` returns a `viewer` block; alias resolves when set and
    is `null` otherwise.
14. Post-closure handoff render does not expand entries by default; it
    renders the compact survived-state projection.
15. Active handoff renders an `On-record mirror` heartbeat with note
    count and latest note source.
16. Close page approval succeeds even if memo-file write fails; when
    write succeeds, `~/.council/sessions/<projectKey>/memo.md` exists.

# 12. Dogfood Gate

Canonical dogfood task:

```text
sample default rate limit policy council
```

Pass criteria:

- the principal starts the council from an agent window.
- Claude and Codex both contribute through short commands.
- No UUIDs, JSON, or raw MCP calls appear in the user path.
- The principal never has to type or click a UUID/URL just to close.
  `/council end` is the closure path; the close page is opt-in for
  edit/overrule.
- Principal can close normally in under 30 seconds.
- the principal does not feel like he is maintaining the ledger manually.
- Fresh agent reads handoff and correctly explains:
  - what survived
  - what was rejected
  - what remains unresolved
  - what not to relitigate
  - what would reopen

If this fails, stop adding protocol.
