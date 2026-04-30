# Council

**Redline for AI agent meetings.**

Claude proposes. Codex challenges. Claude revises. You close.

Meeting notes record what happened. Council records what survived.

Council is a local-first MCP server and meeting ledger for
principal-chaired meetings between AI coding agents. It keeps the
parts that should survive the meeting:
accepted claims, rejected branches, unresolved objections,
do-not-relitigate points, the current cut, and what would reopen a
decision.

Council is not an agent group chat, a transcript recorder, a voting
system, or an autonomous swarm runtime. It is also not a multi-model
consensus runner: it does not call a panel of models, rank their
answers, or synthesize a model-written final response. Agents can
propose, object, revise, and propose closure. The principal closes.

Current status: **alpha local MVP**. Breaking changes are expected.
Maintenance is solo and ad hoc: issues and PRs are welcome, but there
is no response SLA. The repo is not abandoned; I use Council in my own
work, which is what keeps it alive.

## At a Glance

| Area | Council |
| --- | --- |
| For | One principal working with multiple agent windows |
| Current agents | Claude Code and Codex CLI |
| Interface | Claude slash command + MCP tools |
| Storage | Local PostgreSQL + small files under `~/.council/` |
| Core rule | Agents can propose closure; only the principal closes |
| Output | Compact handoff: what survived, what was rejected, what would reopen |
| Active councils | Handoff is focused by default; full structured log requires `purpose='audit'` |
| Closed councils | Transcript rows are archived; default handoff returns compact state |
| License | Apache-2.0 |

## How It Works

```text
                         chaired by the principal
                                  │
                                  │ /council "topic"
                                  │ /council directive ...
                                  │ /council end ...
                                  ▼
+----------------+        MCP        +----------------------+        MCP        +---------------+
| Claude Code    | ───────────────▶  | Council substrate    |  ◀────────────── | Codex CLI     |
| proposes       |                  | Postgres + ~/.council |                  | challenges    |
| revises        | ◀───────────────  | entries + decisions  |  ─────────────▶ | extends       |
+----------------+                  +----------------------+                  +---------------+
                                             │
                                             ▼
                                  compact handoff after closure

                survived / rejected / unresolved / do-not-relitigate / would-reopen
```

Council is pull-based, not push-based: it does not wake other agent
windows automatically. You chair the meeting by switching windows and
asking each agent to respond.

`council.handoff` returns markdown designed for the next agent to read
directly:

```text
# Council: default-rate-limit-policy

## You are
- Identity: **claude** (claude-code)
- Addressed: yes
- Your action: respond

## Council state: `none`

## Survived state
### What survived (endorsed)
- per-tenant rate limits via JWT customer_id

### What was rejected
- global rate limit policy

### Do not relitigate
- global-only throttling without tenant context

- Current cut: per-tenant rate limits via JWT customer_id
- What would reopen: billing-team requires per-API-key tracking

## Recent directives
- latest · type: `address` · addressed to: `codex-cli`
  > Challenge the global-limit fallback before anyone closes this.
- prior · type: `address` · addressed to: `claude-code`
  > Draft the tenant-keyed option first.

## On-record mirror
- Context notes: 4
- Last note: [agent] (codex-cli) · 12:34
```

## 30-Second Flow

```text
Claude Code:
  /council "Should this section become a standalone essay?"
  # Claude records a draft position.

Codex CLI:
  Use the council MCP server. Read the active council and respond.
  # Codex reads the same ledger and challenges or extends the draft.

Claude Code:
  /council respond
  # Claude revises after reading Codex's challenge.

Any agent window:
  /council end "Final rationale."
  # The principal closes the council. A compact handoff remains.

Fresh agent:
  /council
  # Sees what survived without reading the transcript.
```

During an active council, agents mirror substantive principal context
into `council.note` before replying, so another window can see what
happened without the principal repeating it. Agent replies are recorded
once: a `council.respond` / `challenge` / `revise` / `memo` /
`propose_close` entry is already on-record, and `agent_utterance` notes
are only for substantive replies that do not write another structured
entry. These tool payloads should stay compact: they record durable
state, not the full prose reply. The active handoff shows an
`On-record mirror` block with the total note count and the latest note
source, then shows a bounded latest-note window. Full transcript rows
are available with `purpose='audit'`, but normal handoff stays focused
enough for agents to read inline.

## Known Limits In Alpha

- **On-record mirroring is agent discipline, not a hard protocol
  guarantee.** Council provides `council.note` and prompts agents to
  mirror substantive principal context before replying. If an agent
  forgets, the other window will not see that turn until someone
  records it; the active handoff's note count / latest-note line is
  the current heartbeat for detecting that degradation.
- **The memo file has no browser or CLI index yet.** Closure writes a
  local memo under `~/.council/sessions/<project-key>/memo.md` and
  `/council end` prints that path, but the alpha does not provide a
  memo browser.
- **Only one active council is tracked per machine.** The current MVP
  uses `~/.council/current-project` as a single pointer.
- **Overrule is available through the optional close page, not a
  first-screen slash command.** The happy path is `/council end`.
- **Claude and Codex are intentionally asymmetric.** Claude Code gets a
  `/council` slash command; Codex CLI uses MCP tools plus natural
  language because Codex does not route project-defined slash commands.

## Requirements

- Node.js 20+
- pnpm
- PostgreSQL
- Claude Code for slash commands
- Codex CLI or another MCP-capable agent for a second reviewer

## Quick Start

```bash
git clone https://github.com/council-protocol/council-protocol.git
cd council-protocol
pnpm install

cp .env.example .env.local
# Edit DATABASE_URL and TEST_DATABASE_URL in .env.local.

pnpm db:migrate

pnpm council:setup --email you@example.com
pnpm council:doctor
```

`council:setup` also applies Council's idempotent `entry_kind.note`
enum extension. It is intentionally outside the Drizzle migration
stream because `ALTER TYPE ... ADD VALUE` is fragile inside
transaction-managed migration batches.

Start the local HTTP bridge:

```bash
pnpm council:api
```

Install the Claude Code slash command:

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

Restart Claude Code after installing the slash command and MCP server.

The slash command body only loads as the system prompt for the turn
you type `/council`. To keep Claude on-protocol across all turns of
an active council (don't shell out to `jq`/`python3` to inspect MCP
results, mirror substantive turns through `council.note`, never
paste UUIDs), copy this repository's `CLAUDE.md` into the working
directory you run councils from:

```bash
cp /absolute/path/to/council-protocol/CLAUDE.md /your/project/CLAUDE.md
# or, for council to apply to every project:
cp /absolute/path/to/council-protocol/CLAUDE.md ~/.claude/CLAUDE.md
```

## Codex CLI

Codex CLI does **not** support project-defined slash commands. In Codex
you do not type `/council`. Configure the MCP server, then ask Codex in
natural language to use the Council MCP server.

Example `~/.codex/config.toml`:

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
```

Copy or reference this repository's `AGENTS.md` from any project where
Codex should participate in councils. That file tells Codex when to use
`council.handoff`, `council.respond`, `council.challenge`,
`council.revise`, `council.note`, `council.propose_close`, and
`council.end` when you explicitly type `council end`. (The Claude Code
counterpart is the `CLAUDE.md` install step above; both files carry the
same rules.)

Verify:

```bash
codex mcp list
pnpm council:doctor
```

## Commands

Claude Code slash commands:

```text
/council                         show active council handoff
/council "topic"                 start a council
/council directive "..."         record a principal directive
/council respond                 ask the current agent to contribute
/council note "..."              put principal context on record
/council memo                    ask the current agent to snapshot state
/council end "rationale"         close the council as principal
/council alias <name>            name this local window
```

Codex uses the same ledger through MCP tools, not slash commands.

## Development

```bash
pnpm typecheck
pnpm test
pnpm council:dogfood-smoke
```

`pnpm council:dogfood-smoke` runs a non-interactive substrate smoke:
start council, record notes, respond, challenge, revise, propose close,
close, then verify a fresh handoff. It does not replace real
two-window dogfood.

## Roadmap

Council v0.1 is a local, single-principal alpha.

Likely v0.2:

- Per-directory active councils, so different repos can host different
  meetings.
- Better install flow for Claude Code and Codex.
- More reliable on-record mirroring across agent turns.
- A way to list and re-read past council memos without grepping
  `~/.council/sessions/`.

Long-term:

- Explore ways for principals to share councils across machines without
  giving up local-first defaults.

## Privacy

Council is local-first. The default MVP stores data in your configured
PostgreSQL database and small local files under `~/.council/`.

Do not publish your `.env.local`, database dumps, `~/.council/`
directory, or dogfood memos unless you intentionally want to share them.

## License

Apache-2.0. See [LICENSE](LICENSE).
