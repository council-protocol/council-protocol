/**
 * Council MCP — internal decision-write helper.
 *
 * Two write paths, both behind public tools that wrap this:
 *   - proposeDecision     → kind='agent_provisional'
 *                            public council.propose_close
 *   - approveDecision     → kind='principal_approved' (NOT in MVP MCP
 *                            surface; reserved for the C5 close-page
 *                            server action)
 *
 * Substrate guarantees:
 *   - actor_id / actor_kind are server-resolved
 *   - what_would_reopen non-empty (DB column NOT NULL; verb-layer
 *     additionally rejects whitespace-only)
 *   - principal_approved closures must come from an actor_kind=
 *     'principal' context (DB CHECK
 *     decision_principal_approval_requires_principal_actor)
 *   - principal_approved closures must carry closure_type ∈
 *     {normal, overrule} (DB CHECK
 *     decision_closure_type_matches_kind)
 *   - agent_provisional proposals must NOT carry closure_type (same
 *     CHECK; symmetric)
 *   - target_entry_id must be in the same project (composite FK)
 */
import { and, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { decision, entry, project } from "@/lib/db/schema";
import type { CouncilAuthContext } from "../auth";
import { requireAuthenticated } from "../auth";
import { forbidden, invalidInput, notFound } from "../errors";

export type DecisionRow = typeof decision.$inferSelect;
export type ClosureType = "normal" | "overrule";

export type DecisionFieldArgs = {
  projectId: string;
  targetEntryId?: string;
  endorsedPoints?: string[];
  rejectedPoints?: string[];
  unresolvedPoints?: string[];
  doNotRelitigate?: string[];
  currentCut?: string;
  whatWouldReopen: string;
  rationale?: string;
};

export async function proposeDecision(
  db: DB,
  ctx: CouncilAuthContext,
  args: DecisionFieldArgs,
): Promise<{ decision: DecisionRow }> {
  requireAuthenticated(ctx);
  await loadOwnedProject(db, ctx, args.projectId);
  if (args.targetEntryId) {
    await assertEntryInProject(db, args.targetEntryId, args.projectId);
  }

  if (!args.whatWouldReopen.trim()) {
    throw invalidInput(
      "whatWouldReopen must be non-empty (use 'final_no_reopen' for principal-final closures)",
    );
  }

  const [inserted] = await db
    .insert(decision)
    .values({
      projectId: args.projectId,
      actorId: ctx.delegateAgent.id,
      actorKind: ctx.actorKind === "principal" ? "principal" : "delegate",
      kind: "agent_provisional",
      targetEntryId: args.targetEntryId ?? null,
      endorsedPoints: args.endorsedPoints ?? [],
      rejectedPoints: args.rejectedPoints ?? [],
      unresolvedPoints: args.unresolvedPoints ?? [],
      doNotRelitigate: args.doNotRelitigate ?? [],
      currentCut: args.currentCut ?? null,
      whatWouldReopen: args.whatWouldReopen,
      rationale: args.rationale ?? null,
      // closure_type stays NULL on agent_provisional (CHECK enforces).
    })
    .returning();

  if (!inserted) {
    throw new Error("proposeDecision: INSERT returned no row");
  }
  return { decision: inserted };
}

export type ApproveDecisionArgs = DecisionFieldArgs & {
  closureType: ClosureType;
};

/**
 * Reserved for C5 close-page server action. NOT registered as an MCP
 * tool. Reachable only from a context constructed via
 * buildAuthContextForTest({principalKind: true}) (in tests) or the
 * future principal web auth path (C5).
 *
 * Calling this from a delegate context throws `forbidden` — the same
 * surface-and-reject pattern the prior prototype used.
 */
export async function approveDecision(
  db: DB,
  ctx: CouncilAuthContext,
  args: ApproveDecisionArgs,
): Promise<{ decision: DecisionRow }> {
  requireAuthenticated(ctx);

  if (ctx.actorKind !== "principal") {
    throw forbidden(
      "principal closure is web-only in MVP. MCP delegate calls cannot " +
        "approve a decision; the principal closes via the local close page.",
    );
  }

  await loadOwnedProject(db, ctx, args.projectId);
  if (args.targetEntryId) {
    await assertEntryInProject(db, args.targetEntryId, args.projectId);
  }
  if (!args.whatWouldReopen.trim()) {
    throw invalidInput(
      "whatWouldReopen must be non-empty (use 'final_no_reopen' for principal-final closures)",
    );
  }

  const [inserted] = await db
    .insert(decision)
    .values({
      projectId: args.projectId,
      actorId: ctx.delegateAgent.id,
      actorKind: "principal",
      kind: "principal_approved",
      targetEntryId: args.targetEntryId ?? null,
      endorsedPoints: args.endorsedPoints ?? [],
      rejectedPoints: args.rejectedPoints ?? [],
      unresolvedPoints: args.unresolvedPoints ?? [],
      doNotRelitigate: args.doNotRelitigate ?? [],
      currentCut: args.currentCut ?? null,
      whatWouldReopen: args.whatWouldReopen,
      rationale: args.rationale ?? null,
      closureType: args.closureType,
    })
    .returning();

  if (!inserted) {
    throw new Error("approveDecision: INSERT returned no row");
  }
  return { decision: inserted };
}

async function loadOwnedProject(
  db: DB,
  ctx: CouncilAuthContext,
  projectId: string,
) {
  if (!ctx.principal) throw notFound("project");
  const [p] = await db
    .select()
    .from(project)
    .where(
      and(
        eq(project.id, projectId),
        eq(project.principalUserId, ctx.principal.id),
      ),
    )
    .limit(1);
  if (!p) throw notFound("project");
  return p;
}

async function assertEntryInProject(
  db: DB,
  entryId: string,
  projectId: string,
): Promise<void> {
  const [e] = await db
    .select({ id: entry.id })
    .from(entry)
    .where(and(eq(entry.id, entryId), eq(entry.projectId, projectId)))
    .limit(1);
  if (!e) {
    throw invalidInput(
      `targetEntryId (${entryId}) does not exist in project (${projectId})`,
    );
  }
}
