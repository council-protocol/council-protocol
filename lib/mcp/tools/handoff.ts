/**
 * council.handoff.
 *
 * Returns a state-projection of the council shaped per spec §9 +
 * §9.1, plus the markdown render for agent display.
 *
 * Key behaviors:
 *   - viewer block: who is this read FOR (alias / window / addressed)
 *   - state-projection: endorsed / rejected / unresolved /
 *     do_not_relitigate / current_cut / what_would_reopen sourced
 *     from the latest decision (principal_approved beats
 *     agent_provisional)
 *   - must-read selection: open challenges + canonical memo + latest
 *     directive + active proposal
 *   - recent directive stack: latest few principal directives so a
 *     follow-up directive does not hide the immediate prior instruction
 *   - compaction: when stateSource = principal_approved, the markdown
 *     render skips entry expansion (spec §9.1)
 *   - human-readable IDs: C1/C2 (claims), O1/O2 (challenges),
 *     R1/R2 (revisions), D1 (decisions). UUIDs do not appear in the
 *     rendered markdown (spec §8).
 */
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import type { CouncilAuthContext } from "../auth";
import { requireAuthenticated } from "../auth";
import { notFound } from "../errors";
import { expectEnum, expectStringOptional } from "../validate";
import { resolveProjectId } from "../active-project";
import { decision, entry, project } from "@/lib/db/schema";
import { resolveWindowId } from "../render/window";
import { resolveAlias } from "../render/aliases";
import { computeIdLabels, type IdLabels } from "../render/ids";
import {
  renderHandoffMarkdown,
  type MarkdownPack,
  type ViewerForRender,
} from "../render/markdown";

export const handoffInputShape = {
  projectId: z.unknown().optional(),
  purpose: z.unknown().optional(),
} as const;

type HandoffArgs = {
  projectId?: unknown;
  purpose?: unknown;
  /**
   * Override env-based viewer resolution. Used by the HTTP command
   * bridge (lib/web/command-handler.ts /council status path) where
   * the calling agent's window context comes via request body, not
   * server env. The MCP-tool path leaves this undefined and the
   * resolver falls back to process.env (which IS the agent's env
   * because each agent client spawns its own MCP subprocess).
   *
   * agentLabel: when present, replaces ctx.delegateAgent.label in
   *   the viewer block. Required for the HTTP path because that
   *   path runs under principal context where ctx.delegateAgent is
   *   the principal's hybrid agent (label="Local Council agent")
   *   — which is NOT the calling window's agent label.
   * windowId: when present (including null), replaces the env-based
   *   resolveWindowId() result. The alias is then resolved from the
   *   alias file using this windowId.
   */
  viewerOverride?: {
    windowId?: string | null;
    agentLabel?: string | null;
  };
};

const ACTIVE_RECENT_NOTES_LIMIT = 5;
const ACTIVE_RECENT_DIRECTIVES_LIMIT = 3;

const PURPOSES = [
  "review",
  "revise",
  "respond",
  "resume",
  "audit",
  "close",
] as const;
export type HandoffPurpose = (typeof PURPOSES)[number];

export type HandoffEntry = typeof entry.$inferSelect;
export type HandoffDecision = typeof decision.$inferSelect;
export type CouncilLifecycleStatus =
  | "active"
  | "awaiting_principal_ruling"
  | "closed";

export type HandoffViewer = {
  agentLabel: string | null;
  windowId: string | null;
  alias: string | null;
  isAddressed: boolean;
  requestedAction: string | null;
};

export type HandoffPack = {
  projectId: string;
  projectKey: string;
  purpose: HandoffPurpose;
  pattern: string;
  /** Derived council lifecycle status for agent display. */
  status: CouncilLifecycleStatus;
  /** Raw project row status. Usually "active" even after a council closes. */
  projectStatus: string;

  viewer: HandoffViewer;

  stateSource: "principal_approved" | "agent_provisional" | "none";
  endorsedPoints: string[];
  rejectedPoints: string[];
  unresolvedPoints: string[];
  doNotRelitigate: string[];
  currentCut: string | null;
  whatWouldReopen: string | null;

  mustReadEntries: HandoffEntry[];
  /** Recent context-share notes (kind='note'), newest first.
   *  Surfaced prominently in the markdown so cross-window context
   *  doesn't get buried in must-read selection. Empty post-closure. */
  recentNotes: HandoffEntry[];
  /** Total kind='note' entries, even when recentNotes is windowed. */
  contextNoteCount: number;
  /** Recent principal directives, newest first. Empty post-closure. */
  recentDirectives: HandoffEntry[];
  entries: HandoffEntry[];
  decisions: HandoffDecision[];
  latestDecision: HandoffDecision | null;
  archivedEntryCount: number;

  /** Pre-rendered markdown (compacted per stateSource per §9.1).
   *  The MCP server returns this as the tool's text content. */
  markdown: string;
};

export async function packHandoff(
  db: DB,
  ctx: CouncilAuthContext,
  args: HandoffArgs,
): Promise<HandoffPack> {
  requireAuthenticated(ctx);

  const projectId = resolveProjectId(args.projectId);
  const purpose = parsePurpose(args.purpose);

  // Cross-principal access collapses to not_found (privacy).
  const [proj] = await db
    .select()
    .from(project)
    .where(
      and(
        eq(project.id, projectId),
        eq(project.principalUserId, ctx.principal.id),
      ),
    )
    .limit(1);
  if (!proj) throw notFound("project");

  const entries = await db
    .select()
    .from(entry)
    .where(eq(entry.projectId, projectId))
    .orderBy(desc(entry.createdAt), desc(entry.id));

  const decisions = await db
    .select()
    .from(decision)
    .where(eq(decision.projectId, projectId))
    .orderBy(desc(decision.createdAt), desc(decision.id));

  const latestDecision = decisions[0] ?? null;
  const latestPrincipalApproved =
    decisions.find((d) => d.kind === "principal_approved") ?? null;
  const latestProvisional =
    decisions.find((d) => d.kind === "agent_provisional") ?? null;

  // State-projection precedence: latest principal_approved beats
  // latest agent_provisional.
  const projectionSource: HandoffDecision | null =
    latestPrincipalApproved ?? latestProvisional ?? null;

  const stateSource: HandoffPack["stateSource"] = latestPrincipalApproved
    ? "principal_approved"
    : projectionSource
      ? "agent_provisional"
      : "none";
  const lifecycleStatus = deriveLifecycleStatus(stateSource);
  const auditMode = purpose === "audit";
  const compactStructured =
    stateSource === "principal_approved" && purpose !== "audit";

  const ids = computeIdLabels(entries, decisions);

  // Directives are ordered newest-first because entries are.
  const allDirectives = entries.filter((e) => e.kind === "directive");
  const latestDirective = allDirectives[0] ?? null;

  // Viewer resolution.
  const viewer = resolveViewer(ctx, latestDirective, args.viewerOverride);

  // Must-read selection.
  const mustReadEntries = selectMustRead(
    entries,
    decisions,
    compactStructured ? "principal_approved" : stateSource,
  );

  // Recent context notes — empty post-closure (compaction §9.1).
  // Active default is intentionally windowed. Earlier dogfood showed
  // that returning every note in a long meeting made agents spawn
  // subagents or shell out to extract state, which violates the
  // product UX. `purpose='audit'` is the explicit full-log escape
  // hatch.
  const allNotes = entries.filter((e) => e.kind === "note");
  const recentNotes: HandoffEntry[] =
    compactStructured
      ? []
      : auditMode
        ? allNotes
        : allNotes.slice(0, ACTIVE_RECENT_NOTES_LIMIT);
  const contextNoteCount = compactStructured ? 0 : allNotes.length;

  // Recent directive stack — empty post-closure (compaction §9.1).
  // The latest directive still controls viewer.addressed/action, but
  // the render includes a bounded stack so consecutive principal
  // directives remain visible to the next window.
  const recentDirectives: HandoffEntry[] =
    compactStructured
      ? []
      : auditMode
        ? allDirectives
        : allDirectives.slice(0, ACTIVE_RECENT_DIRECTIVES_LIMIT);

  // Active decision = principal_approved when present, else latest
  // agent_provisional. Used by render's "Pending closure proposal"
  // or "Final ruling" section.
  const activeDecision =
    latestPrincipalApproved ?? latestProvisional ?? null;

  const renderInput: MarkdownPack = {
    projectKey: proj.key,
    purpose,
    pattern: proj.pattern,
    status: lifecycleStatus,
    stateSource,
    viewer: viewer satisfies ViewerForRender,
    endorsedPoints: projectionSource?.endorsedPoints ?? [],
    rejectedPoints: projectionSource?.rejectedPoints ?? [],
    unresolvedPoints: projectionSource?.unresolvedPoints ?? [],
    doNotRelitigate: projectionSource?.doNotRelitigate ?? [],
    currentCut: projectionSource?.currentCut ?? null,
    whatWouldReopen: projectionSource?.whatWouldReopen ?? null,
    recentDirectives,
    mustReadEntries,
    recentNotes,
    contextNoteCount,
    totalEntries: entries.length,
    activeDecision,
    ids,
  };

  const markdown = renderHandoffMarkdown(renderInput);
  const exposedEntries = compactStructured
    ? []
    : auditMode
      ? entries
      : mustReadEntries;
  const exposedDecisions = compactStructured
    ? activeDecision
      ? [activeDecision]
      : []
    : decisions;

  return {
    projectId,
    projectKey: proj.key,
    purpose,
    pattern: proj.pattern,
    status: lifecycleStatus,
    projectStatus: proj.status,
    viewer,
    stateSource,
    endorsedPoints: renderInput.endorsedPoints,
    rejectedPoints: renderInput.rejectedPoints,
    unresolvedPoints: renderInput.unresolvedPoints,
    doNotRelitigate: renderInput.doNotRelitigate,
    currentCut: renderInput.currentCut,
    whatWouldReopen: renderInput.whatWouldReopen,
    mustReadEntries,
    recentNotes,
    contextNoteCount,
    recentDirectives,
    entries: exposedEntries,
    decisions: exposedDecisions,
    latestDecision: compactStructured ? activeDecision : latestDecision,
    archivedEntryCount: compactStructured ? entries.length : 0,
    markdown,
  };
}

function deriveLifecycleStatus(
  stateSource: HandoffPack["stateSource"],
): CouncilLifecycleStatus {
  if (stateSource === "principal_approved") return "closed";
  if (stateSource === "agent_provisional") return "awaiting_principal_ruling";
  return "active";
}

function parsePurpose(value: unknown): HandoffPurpose {
  const opt = expectStringOptional(value, "purpose");
  if (opt === undefined) return "respond";
  return expectEnum(opt, PURPOSES, "purpose");
}

// ---------------------------------------------------------------------------
// Viewer
// ---------------------------------------------------------------------------

function resolveViewer(
  ctx: CouncilAuthContext,
  latestDirective: HandoffEntry | null,
  override?: { windowId?: string | null; agentLabel?: string | null },
): HandoffViewer {
  // agentLabel: HTTP bridge supplies the calling window's label;
  // MCP path falls back to ctx.delegateAgent.label (which IS the
  // per-label llm_agent on the MCP path, e.g., 'claude-code').
  const agentLabel =
    override?.agentLabel !== undefined
      ? override.agentLabel
      : (ctx.delegateAgent?.label ?? null);
  // windowId: HTTP bridge supplies it from the request body; MCP
  // path falls back to env-based resolveWindowId() (which is the
  // agent's env because the MCP client spawns its own subprocess).
  const windowId =
    override !== undefined
      ? (override.windowId ?? null)
      : resolveWindowId().id;
  const alias = resolveAlias(windowId);

  // Determine whether the latest directive (if any) targets this
  // viewer. Match against alias first, then agent label. Empty/null
  // directive_target = "everyone" (isAddressed=true).
  const target = readDirectiveTarget(latestDirective);
  const isAddressed = matchesViewer(target, alias, agentLabel);

  // requestedAction: short string describing what to do this turn.
  // Logic:
  //   no directive yet                     → "respond"  (open council)
  //   directive type='summarize'           → "synthesize"
  //   directive addressed to this viewer   → "respond"
  //   directive addressed to another alias → "standby"
  const requestedAction = deriveRequestedAction(
    latestDirective,
    isAddressed,
  );

  return {
    agentLabel,
    windowId,
    alias,
    isAddressed,
    requestedAction,
  };
}

function readDirectiveTarget(d: HandoffEntry | null): string | null {
  if (!d) return null;
  const sj = d.structuredJson as Record<string, unknown> | null;
  const t = sj?.["directive_target"];
  if (typeof t === "string" && t.trim()) return t.trim();
  return null;
}

function matchesViewer(
  target: string | null,
  alias: string | null,
  agentLabel: string | null,
): boolean {
  if (!target) return true; // no target → addressed to everyone
  if (alias && target === alias) return true;
  if (agentLabel && target === agentLabel) return true;
  return false;
}

function deriveRequestedAction(
  d: HandoffEntry | null,
  isAddressed: boolean,
): string | null {
  if (!d) return "respond";
  const sj = d.structuredJson as Record<string, unknown> | null;
  const dirType = sj?.["directive_type"];
  if (dirType === "summarize") return "synthesize";
  if (!isAddressed) return "standby";
  return "respond";
}

// ---------------------------------------------------------------------------
// Must-read selection
// ---------------------------------------------------------------------------

function selectMustRead(
  entries: HandoffEntry[],
  decisions: HandoffDecision[],
  stateSource: HandoffPack["stateSource"],
): HandoffEntry[] {
  // Compaction: post-closure must-read is empty (final ruling lives
  // in survived-state fields; no need to re-surface entries).
  if (stateSource === "principal_approved") return [];

  // Active / provisional: build a focused set.
  //   - latest directive
  //   - canonical memo (latest kind=memo)
  //   - any review entries with open blocker challenges (verb-layer:
  //     a "blocker" is challenge.severity='blocker'; "open" means no
  //     subsequent revision's resolves_entry_ids includes this review)
  //   - latest 3 entries of any kind (newest activity)

  const out = new Map<string, HandoffEntry>();

  const latestDirective = entries.find((e) => e.kind === "directive");
  if (latestDirective) out.set(latestDirective.id, latestDirective);

  const latestMemo = entries.find((e) => e.kind === "memo");
  if (latestMemo) out.set(latestMemo.id, latestMemo);

  // Open blockers: walk reviews; collect resolved ids from revisions.
  const resolved = new Set<string>();
  for (const e of entries) {
    if (e.kind !== "revision") continue;
    const sj = e.structuredJson as Record<string, unknown> | null;
    const ids = sj?.["resolves_entry_ids"];
    if (!Array.isArray(ids)) continue;
    for (const id of ids) {
      if (typeof id === "string") resolved.add(id);
    }
  }
  for (const e of entries) {
    if (e.kind !== "review") continue;
    if (resolved.has(e.id)) continue;
    const sj = e.structuredJson as Record<string, unknown> | null;
    const challenges = sj?.["challenges"];
    if (!Array.isArray(challenges)) continue;
    const hasBlocker = challenges.some(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        (c as Record<string, unknown>)["severity"] === "blocker",
    );
    if (hasBlocker) out.set(e.id, e);
  }

  // Top-3 newest, regardless of kind.
  for (const e of entries.slice(0, 3)) {
    out.set(e.id, e);
  }

  // Order the must-read set by createdAt DESC (newest first).
  return [...out.values()].sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() ||
      b.id.localeCompare(a.id),
  );
}
