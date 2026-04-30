/**
 * council.propose_close — current agent proposes a closure.
 *
 * Writes an `agent_provisional` decision with the closure shape:
 * endorsed/rejected/unresolved points, do-not-relitigate, current
 * cut, what-would-reopen, optional rationale. Per spec invariant #4,
 * agent consensus is NOT principal closure — this only proposes;
 * the principal closes via /council end or the close page.
 *
 * closure_type is intentionally NOT accepted on this path: the DB
 * CHECK `decision_closure_type_matches_kind` requires it to be NULL
 * on agent_provisional. closure_type is set by the principal when
 * approving (web close page) — that's where 'normal' vs 'overrule'
 * gets decided.
 *
 * Wire shape:
 *
 *   {
 *     projectId: string,
 *     targetEntryId?: string,    // typically the canonical memo entry
 *     endorsedPoints?: string[],
 *     rejectedPoints?: string[],
 *     unresolvedPoints?: string[],
 *     doNotRelitigate?: string[],
 *     currentCut?: string,
 *     whatWouldReopen: string,   // required, non-empty
 *     rationale?: string
 *   }
 */
import { z } from "zod";
import type { DB } from "@/lib/db/client";
import type { CouncilAuthContext } from "../auth";
import {
  proposeDecision as internalProposeDecision,
  type DecisionRow,
} from "../internal/decisions";
import {
  expectString,
  expectStringArray,
  expectStringOptional,
  expectUuidOptional,
} from "../validate";
import { resolveProjectId } from "../active-project";

export const proposeCloseInputShape = {
  projectId: z.unknown().optional(),
  targetEntryId: z.unknown().optional(),
  endorsedPoints: z.unknown().optional(),
  rejectedPoints: z.unknown().optional(),
  unresolvedPoints: z.unknown().optional(),
  doNotRelitigate: z.unknown().optional(),
  currentCut: z.unknown().optional(),
  whatWouldReopen: z.unknown(),
  rationale: z.unknown().optional(),
} as const;

type ProposeCloseArgs = {
  projectId?: unknown;
  targetEntryId?: unknown;
  endorsedPoints?: unknown;
  rejectedPoints?: unknown;
  unresolvedPoints?: unknown;
  doNotRelitigate?: unknown;
  currentCut?: unknown;
  whatWouldReopen?: unknown;
  rationale?: unknown;
};

export type ProposeCloseOutput = { decision: DecisionRow };

export async function proposeClose(
  db: DB,
  ctx: CouncilAuthContext,
  args: ProposeCloseArgs,
): Promise<ProposeCloseOutput> {
  const projectId = resolveProjectId(args.projectId);
  const targetEntryId = expectUuidOptional(args.targetEntryId, "targetEntryId");
  const endorsedPoints = expectStringArray(
    args.endorsedPoints,
    "endorsedPoints",
  );
  const rejectedPoints = expectStringArray(
    args.rejectedPoints,
    "rejectedPoints",
  );
  const unresolvedPoints = expectStringArray(
    args.unresolvedPoints,
    "unresolvedPoints",
  );
  const doNotRelitigate = expectStringArray(
    args.doNotRelitigate,
    "doNotRelitigate",
  );
  const currentCut = expectStringOptional(args.currentCut, "currentCut");
  const whatWouldReopen = expectString(args.whatWouldReopen, "whatWouldReopen");
  const rationale = expectStringOptional(args.rationale, "rationale");

  return internalProposeDecision(db, ctx, {
    projectId,
    targetEntryId,
    endorsedPoints,
    rejectedPoints,
    unresolvedPoints,
    doNotRelitigate,
    currentCut,
    whatWouldReopen,
    rationale,
  });
}
