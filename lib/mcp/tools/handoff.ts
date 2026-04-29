/**
 * council.handoff — read project state for the next agent.
 *
 * C2 ships the substrate-read path:
 *   - cross-principal projectId returns not_found (privacy)
 *   - returns entries[], decisions[], latestDecision (raw rows)
 *   - returns the latest principal_approved closure's state-projection
 *     fields (do_not_relitigate, current_cut, what_would_reopen) IF
 *     such a closure exists; otherwise these are empty/null
 *
 * C3 layers on top:
 *   - mustReadManifest selection (open blockers, canonical memo,
 *     unresolved directives)
 *   - handoff markdown render with C1/O1/R1/D1 IDs
 *   - alias-aware actor display via structuredJson.window_id
 *
 * Wire shape:
 *
 *   {
 *     projectId: string,
 *     purpose?: 'review'|'revise'|'respond'|'resume'|'audit'|'close'
 *   }
 *
 * `purpose` is informational in C2 (doesn't change what's returned).
 * C3 may use it to pick must-read selection policy.
 */
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import type { CouncilAuthContext } from "../auth";
import { requireAuthenticated } from "../auth";
import { notFound } from "../errors";
import {
  expectEnum,
  expectString,
  expectStringOptional,
  expectUuid,
} from "../validate";
import { decision, entry, project } from "@/lib/db/schema";

export const handoffInputShape = {
  projectId: z.unknown(),
  purpose: z.unknown().optional(),
} as const;

type HandoffArgs = {
  projectId?: unknown;
  purpose?: unknown;
};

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

export type HandoffPack = {
  projectId: string;
  purpose: HandoffPurpose;
  pattern: string;
  status: string;

  // State-projection fields. Sourced from latest principal_approved
  // decision when one exists; otherwise from latest agent_provisional;
  // otherwise empty/null.
  stateSource: "principal_approved" | "agent_provisional" | "none";
  endorsedPoints: string[];
  rejectedPoints: string[];
  unresolvedPoints: string[];
  doNotRelitigate: string[];
  currentCut: string | null;
  whatWouldReopen: string | null;

  // Raw data for C3 to compute the must-read manifest + render.
  entries: HandoffEntry[];
  decisions: HandoffDecision[];
  latestDecision: HandoffDecision | null;
};

export async function packHandoff(
  db: DB,
  ctx: CouncilAuthContext,
  args: HandoffArgs,
): Promise<HandoffPack> {
  requireAuthenticated(ctx);

  const projectId = expectUuid(args.projectId, "projectId");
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

  // State-projection precedence: latest principal_approved beats
  // latest agent_provisional. C3 may further refine when multiple
  // approvals exist (revisions / re-closures).
  const projectionSource: HandoffDecision | null =
    latestPrincipalApproved ??
    decisions.find((d) => d.kind === "agent_provisional") ??
    null;

  const stateSource: HandoffPack["stateSource"] = latestPrincipalApproved
    ? "principal_approved"
    : projectionSource
      ? "agent_provisional"
      : "none";

  return {
    projectId,
    purpose,
    pattern: proj.pattern,
    status: proj.status,
    stateSource,
    endorsedPoints: projectionSource?.endorsedPoints ?? [],
    rejectedPoints: projectionSource?.rejectedPoints ?? [],
    unresolvedPoints: projectionSource?.unresolvedPoints ?? [],
    doNotRelitigate: projectionSource?.doNotRelitigate ?? [],
    currentCut: projectionSource?.currentCut ?? null,
    whatWouldReopen: projectionSource?.whatWouldReopen ?? null,
    entries,
    decisions,
    latestDecision,
  };
}

function parsePurpose(value: unknown): HandoffPurpose {
  const opt = expectStringOptional(value, "purpose");
  if (opt === undefined) return "respond";
  return expectEnum(opt, PURPOSES, "purpose");
}
