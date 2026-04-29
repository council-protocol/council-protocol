/**
 * council.revise — current agent revises in response to challenges.
 *
 * Wraps submitEntry with kind='revision'. Spec §8 invariant #3:
 * revisions DECLARE what they resolve. structuredJson MUST carry:
 *   - resolves_entry_ids: non-empty array of UUIDs (the review entries
 *     this revision intends to resolve; each must live in the same
 *     project)
 *   - claims: non-empty array (the revised position the agent stands
 *     behind)
 *
 * parentEntryId points back to the original draft this revises.
 *
 * Wire shape:
 *
 *   {
 *     projectId: string,
 *     parentEntryId: string,         // the draft being revised
 *     body: string,
 *     bodySummary?: string,
 *     structuredJson: {
 *       claims: string[],            // non-empty
 *       resolves_entry_ids: string[],// non-empty UUIDs
 *       chosen_option?: string,
 *       rejected_options?: string[],
 *       phase?: 'converge' | ...
 *     }
 *   }
 */
import { z } from "zod";
import type { DB } from "@/lib/db/client";
import type { CouncilAuthContext } from "../auth";
import {
  submitEntry,
  assertEntryInProject,
  type EntryRow,
  type SubmitEntryArgs,
} from "../internal/entries";
import { invalidInput } from "../errors";
import {
  expectString,
  expectStringOptional,
  expectStructuredJson,
  expectUuid,
  expectUuidOptional,
  expectNonEmptyStringArray,
  expectNonEmptyUuidArray,
} from "../validate";
import { resolveProjectId } from "../active-project";

export const reviseInputShape = {
  projectId: z.unknown().optional(),
  parentEntryId: z.unknown(),
  body: z.unknown(),
  bodySummary: z.unknown().optional(),
  structuredJson: z.unknown().optional(),
  targetEntryId: z.unknown().optional(),
  model: z.unknown().optional(),
  inputHash: z.unknown().optional(),
} as const;

type ReviseArgs = {
  projectId?: unknown;
  parentEntryId?: unknown;
  body?: unknown;
  bodySummary?: unknown;
  structuredJson?: unknown;
  targetEntryId?: unknown;
  model?: unknown;
  inputHash?: unknown;
};

export type ReviseOutput = { entry: EntryRow };

export async function revise(
  db: DB,
  ctx: CouncilAuthContext,
  args: ReviseArgs,
): Promise<ReviseOutput> {
  const projectId = resolveProjectId(args.projectId);
  const parentEntryId = expectUuid(args.parentEntryId, "parentEntryId");
  const body = expectString(args.body, "body");
  if (!body.trim()) throw invalidInput("body must be non-empty");
  const bodySummary = expectStringOptional(args.bodySummary, "bodySummary");
  const structured = expectStructuredJson(args.structuredJson);

  const claims = expectNonEmptyStringArray(
    structured["claims"],
    "structuredJson.claims",
  );
  const resolvesEntryIds = expectNonEmptyUuidArray(
    structured["resolves_entry_ids"],
    "structuredJson.resolves_entry_ids",
  );

  const targetEntryId = expectUuidOptional(args.targetEntryId, "targetEntryId");

  // Verb-layer existence + kind check on every resolves_entry_ids[].
  // resolves_entry_ids lives in JSONB so substrate FKs cannot reach
  // it. Without this loop, an agent could claim a revision resolved
  // objections that don't exist or belong to another project —
  // directly weakening challenge → revision traceability.
  //
  // Restrict allowed kinds to 'review' and 'import' (imports may
  // carry challenges from outside Council per principal-mediated
  // import semantics; reviews are the canonical case). 'draft' /
  // 'memo' / 'directive' / 'revision' do NOT make sense as resolves
  // targets; rejecting them up front catches mistyped agent prompts.
  for (let i = 0; i < resolvesEntryIds.length; i++) {
    await assertEntryInProject(
      db,
      resolvesEntryIds[i]!,
      projectId,
      `structuredJson.resolves_entry_ids[${i}]`,
      { allowedKinds: ["review", "import"] as const },
    );
  }

  const enrichedStructured: Record<string, unknown> = {
    ...structured,
    claims,
    resolves_entry_ids: resolvesEntryIds,
  };

  const submitArgs: SubmitEntryArgs = {
    projectId,
    kind: "revision",
    body,
    bodySummary,
    structuredJson: enrichedStructured,
    parentEntryId,
    targetEntryId,
    model: expectStringOptional(args.model, "model"),
    inputHash: expectStringOptional(args.inputHash, "inputHash"),
  };
  return submitEntry(db, ctx, submitArgs);
}
