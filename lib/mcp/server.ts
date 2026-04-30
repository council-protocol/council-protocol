/**
 * Council MCP server.
 *
 * Public namespace: `council.*`
 * Tools registered (8, exactly):
 *   council.handoff
 *   council.respond
 *   council.challenge
 *   council.revise
 *   council.memo
 *   council.note            ← lightweight context share (no claims)
 *   council.propose_close
 *   council.end             ← principal-requested normal closure
 *
 * `council.memo` backs the
 * /council memo and /council end persistence flow (§5.4); it writes
 * kind='memo' and never mutates decisions.
 *
 * `council.note` was added after dogfood feedback: free chat in one
 * agent window did not propagate to the other window, forcing the
 * principal to repeat themselves. Notes are explicit context-share
 * entries — body required, claims NOT required, never state-changing.
 *
 * Principal-only operations (directive, approve, overrule) are NOT
 * exposed as MCP tools per spec §7. The one exception is
 * `council.end`, a narrow Codex-side bridge for the principal's
 * explicit "council end" instruction. It reuses the same closure core
 * as `/council end`; agents still use council.propose_close for
 * proposals and must not call council.end autonomously.
 *
 * No legacy aliases. The MVP ships a clean Council surface.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DB } from "@/lib/db/client";
import type { CouncilAuthContext } from "./auth";
import { resolveAuthFromEnv } from "./auth";
import { toMcpErrorResult } from "./errors";

import {
  packHandoff,
  handoffInputShape,
  type HandoffPack,
} from "./tools/handoff";
import { respond, respondInputShape } from "./tools/respond";
import { challenge, challengeInputShape } from "./tools/challenge";
import { revise, reviseInputShape } from "./tools/revise";
import { memo, memoInputShape } from "./tools/memo";
import { note, noteInputShape } from "./tools/note";
import {
  proposeClose,
  proposeCloseInputShape,
} from "./tools/propose_close";
import { end, endInputShape } from "./tools/end";

export const SERVER_NAME = "council";
export const SERVER_VERSION = "0.1.0";

export type BuildServerOptions = {
  db: DB;
  /**
   * Optional override for the auth context. Tests use this to inject
   * a fixed `(user, agent)` instead of resolving via env. Production
   * callers omit it — `scripts/council-mcp.ts` resolves from env.
   */
  authContext?: CouncilAuthContext;
};

/** Public list of every tool name this server registers. Tests use
 *  this to assert the surface shape (no legacy aliases, no broad
 *  principal-only tools). */
export const PUBLIC_TOOL_NAMES = [
  "council.handoff",
  "council.respond",
  "council.challenge",
  "council.revise",
  "council.memo",
  "council.note",
  "council.propose_close",
  "council.end",
] as const;

export async function buildCouncilMcpServer(
  opts: BuildServerOptions,
): Promise<McpServer> {
  const ctx: CouncilAuthContext =
    opts.authContext ?? (await resolveAuthFromEnv(opts.db));

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  registerHandoff(server, opts.db, ctx);
  registerRespond(server, opts.db, ctx);
  registerChallenge(server, opts.db, ctx);
  registerRevise(server, opts.db, ctx);
  registerMemo(server, opts.db, ctx);
  registerNote(server, opts.db, ctx);
  registerProposeClose(server, opts.db, ctx);
  registerEnd(server, opts.db, ctx);

  return server;
}

// ---------------------------------------------------------------------------
// Wrappers
// ---------------------------------------------------------------------------

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  idempotentHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;

function withMcpErrorHandling<T extends unknown[], R extends object>(
  handler: (...args: T) => Promise<R>,
) {
  return async (...args: T) => {
    try {
      return await handler(...args);
    } catch (err) {
      return toMcpErrorResult(err);
    }
  };
}

type ToolSuccessResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
};

function jsonToolResult<T extends Record<string, unknown>>(
  payload: T,
): ToolSuccessResult {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

// ---------------------------------------------------------------------------
// Tool registrations
// ---------------------------------------------------------------------------

function registerHandoff(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.handoff",
    {
      title: "Read project state for the next agent",
      description:
        "Return a state-organized projection of the council: lifecycle status (active | awaiting_principal_ruling | closed), state-source flag (principal_approved | agent_provisional | none), endorsed/rejected/unresolved points, do_not_relitigate, current_cut, what_would_reopen, plus markdown for direct agent display. Active councils are focused by default: entries[] contains only must-read rows and recentNotes contains a small latest-note window while contextNoteCount reports the total. Closed councils are compacted by default: entries[] is empty and decisions[] contains only the final ruling. Use purpose='audit' only when raw structured entries / full note log are intentionally needed. If projectId is omitted, uses ~/.council/current-project. Cross-principal projectId returns not_found. Inputs: optional projectId (UUID); purpose ∈ {review, revise, respond, resume, audit, close}, default 'respond'.",
      inputSchema: handoffInputShape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out: HandoffPack = await packHandoff(db, ctx, args);
      // Markdown is the agent-display text;
      // structuredContent carries the pack for programmatic
      // consumption. Closed councils are compacted by default so the
      // agent does not inherit the whole transcript as JSON.
      return {
        content: [{ type: "text" as const, text: out.markdown }],
        structuredContent: {
          ...(out as unknown as Record<string, unknown>),
        },
      };
    }),
  );
}

function registerRespond(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.respond",
    {
      title: "Current agent contributes a draft to the active council",
      description:
        "Append a kind='draft' entry to the active council (or explicit projectId). If projectId is omitted, uses ~/.council/current-project. structuredJson MUST carry non-empty `claims` (1+ atomic statements the agent stands behind). Keep body compact: a durable ledger summary, not the full prose you will say to the principal. Optional fields: bodySummary, parentEntryId, refs, structuredJson.options/preferred_option/agrees_with_entry_ids/phase. actor_id / actor_kind are SERVER-RESOLVED from auth context. Cross-project parent/refs return invalid_input. Returns { entry: EntryRow }.",
      inputSchema: respondInputShape,
      annotations: WRITE_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out = await respond(db, ctx, args);
      return jsonToolResult({ ...(out as unknown as Record<string, unknown>) });
    }),
  );
}

function registerChallenge(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.challenge",
    {
      title: "Current agent files a structured objection",
      description:
        "Append a kind='review' entry to the active council (or explicit projectId). If projectId is omitted, uses ~/.council/current-project. targetEntryId (top-level) names the primary entry under review. structuredJson.challenges MUST be a non-empty array; each challenge has target_entry_id (UUID, same project), severity ∈ {blocker, medium, nit}, text (non-empty). Keep body compact; put detailed explanation in the final reply, not in the tool arguments. structuredJson.agreement is optional ∈ {agree, partial, disagree, abstain}. Free-form objections without target_entry_id are rejected. Returns { entry: EntryRow }.",
      inputSchema: challengeInputShape,
      annotations: WRITE_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out = await challenge(db, ctx, args);
      return jsonToolResult({ ...(out as unknown as Record<string, unknown>) });
    }),
  );
}

function registerRevise(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.revise",
    {
      title: "Current agent revises in response to challenges",
      description:
        "Append a kind='revision' entry to the active council (or explicit projectId). If projectId is omitted, uses ~/.council/current-project. parentEntryId names the original draft. structuredJson MUST carry non-empty `claims` AND non-empty `resolves_entry_ids`. Each resolves_entry_ids item MUST point to a kind='review' or kind='import' entry in the same project; drafts, memos, directives, notes, and ordinary convergence are not valid resolve targets. If you are converging without an explicit review/import objection, use council.respond instead. Keep body compact; put detailed explanation in the final reply. Optional: chosen_option, rejected_options, phase. Returns { entry: EntryRow }.",
      inputSchema: reviseInputShape,
      annotations: WRITE_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out = await revise(db, ctx, args);
      return jsonToolResult({ ...(out as unknown as Record<string, unknown>) });
    }),
  );
}

function registerMemo(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.memo",
    {
      title: "Current agent records a canonical memo",
      description:
        "Append a kind='memo' entry that snapshots the active council's current judgment state (or explicit projectId). If projectId is omitted, uses ~/.council/current-project. structuredJson MUST carry non-empty `claims`. Keep body compact and state-oriented. Optional fields (snake_case): surviving_points, rejected_branches, unresolved_objections, do_not_relitigate, current_cut, what_would_reopen, suggested_next_step. A memo is NOT closure — it cannot create or mutate any decision row, including principal_approved. Closure is principal-only via /council end, council.end when the principal explicitly says end in an MCP-only client, or the close page. Returns { entry: EntryRow }.",
      inputSchema: memoInputShape,
      annotations: WRITE_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out = await memo(db, ctx, args);
      return jsonToolResult({ ...(out as unknown as Record<string, unknown>) });
    }),
  );
}

function registerNote(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.note",
    {
      title: "Record a context-share fragment all agents will see",
      description:
        "Append a kind='note' entry. While a council is active, substantive turns should be recorded before the final reply (once your turn ends you cannot call tools anymore). Use structuredJson.note_type='principal_context' to record substantive principal input. Use structuredJson.note_type='agent_utterance' ONLY when your final reply is substantive but you are not writing another structured council entry in this turn. If this turn calls council.respond, council.challenge, council.revise, council.memo, or council.propose_close, that structured entry is your on-record reply; do not duplicate it with an agent_utterance note. body required (no claims required — notes are intentionally lighter than respond). structuredJson.note_type is REQUIRED and must be one of {'principal_context', 'agent_utterance'}; speaker_alias is auto-filled from the calling agent's label when omitted. Optional: claims?, relevance ('context' | 'decision_relevant'), bodySummary (preferred over body for the handoff render when long). projectId optional; falls back to ~/.council/current-project. Returns { entry: EntryRow }.",
      inputSchema: noteInputShape,
      annotations: WRITE_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out = await note(db, ctx, args);
      return jsonToolResult({ ...(out as unknown as Record<string, unknown>) });
    }),
  );
}

function registerProposeClose(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.propose_close",
    {
      title: "Current agent proposes a closure",
      description:
        "Write an agent_provisional decision for the active council (or explicit projectId). If projectId is omitted, uses ~/.council/current-project. whatWouldReopen is REQUIRED (use 'final_no_reopen' for principal-final). Optional: targetEntryId (typically the canonical memo entry), endorsedPoints, rejectedPoints, unresolvedPoints, doNotRelitigate, currentCut, rationale. closure_type is NOT accepted on this path — the principal sets it when approving via the close page. Returns { decision: DecisionRow }.",
      inputSchema: proposeCloseInputShape,
      annotations: WRITE_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out = await proposeClose(db, ctx, args);
      return jsonToolResult({ ...(out as unknown as Record<string, unknown>) });
    }),
  );
}

function registerEnd(
  server: McpServer,
  db: DB,
  ctx: CouncilAuthContext,
): void {
  server.registerTool(
    "council.end",
    {
      title: "Close the council when the principal explicitly says end",
      description:
        "Principal-command bridge for clients without slash commands (especially Codex). Call this ONLY when the principal explicitly writes 'council end' or '/council end' in the current turn. Writes a principal_approved normal closure using the same core as /council end, prefilling from the latest agent_provisional proposal when present, then clears ~/.council/current-project if it points at this project. Do not call autonomously as an agent; agent consensus should use council.propose_close. Inputs: optional projectId (UUID, defaults to ~/.council/current-project), optional note (principal rationale). Returns { projectKey, decisionId, markdown }.",
      inputSchema: endInputShape,
      annotations: WRITE_ANNOTATIONS,
    },
    withMcpErrorHandling(async (args: Record<string, unknown>) => {
      const out = await end(db, ctx, args);
      return {
        content: [{ type: "text" as const, text: out.markdown }],
        structuredContent: { ...(out as unknown as Record<string, unknown>) },
      };
    }),
  );
}
