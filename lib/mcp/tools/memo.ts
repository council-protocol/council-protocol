/**
 * council.memo — current agent records a canonical memo entry.
 *
 * Writes kind='memo'. Spec §5.4: a memo is a snapshot of the
 * council so far — surviving points / rejected branches / unresolved
 * objections / do-not-relitigate candidates / current cut / what
 * would reopen / suggested next step. It is NOT a closure — it
 * cannot create or mutate any decision row, including
 * principal_approved.
 *
 * Wire shape (camelCase top-level, snake_case inside structuredJson):
 *
 *   {
 *     projectId: string,
 *     body: string,                  // the full memo text
 *     bodySummary?: string,
 *     structuredJson: {
 *       claims: string[],            // non-empty (state-changing entry)
 *       surviving_points?: string[],
 *       rejected_branches?: string[],
 *       unresolved_objections?: string[],
 *       do_not_relitigate?: string[],   // candidates; binding only after
 *                                        // principal_approved closure
 *       current_cut?: string,
 *       what_would_reopen?: string,
 *       suggested_next_step?: string
 *     },
 *     parentEntryId?: string,
 *     refs?: string[]
 *   }
 *
 * Acceptance:
 *   - claims required (substrate invariant for state-changing kinds)
 *   - this path NEVER touches decision; closure is principal-only
 *     via /council end or the close page
 */
import { z } from "zod";
import type { DB } from "@/lib/db/client";
import type { CouncilAuthContext } from "../auth";
import {
  submitEntry,
  type EntryRow,
  type SubmitEntryArgs,
} from "../internal/entries";
import { invalidInput } from "../errors";
import {
  expectString,
  expectStringOptional,
  expectStructuredJson,
  expectUuidOptional,
  expectUuidArray,
  expectNonEmptyStringArray,
} from "../validate";
import { resolveProjectId } from "../active-project";

export const memoInputShape = {
  projectId: z.unknown().optional(),
  body: z.unknown(),
  bodySummary: z.unknown().optional(),
  structuredJson: z.unknown().optional(),
  parentEntryId: z.unknown().optional(),
  refs: z.unknown().optional(),
  model: z.unknown().optional(),
  inputHash: z.unknown().optional(),
} as const;

type MemoArgs = {
  projectId?: unknown;
  body?: unknown;
  bodySummary?: unknown;
  structuredJson?: unknown;
  parentEntryId?: unknown;
  refs?: unknown;
  model?: unknown;
  inputHash?: unknown;
};

export type MemoOutput = { entry: EntryRow };

export async function memo(
  db: DB,
  ctx: CouncilAuthContext,
  args: MemoArgs,
): Promise<MemoOutput> {
  const projectId = resolveProjectId(args.projectId);
  const body = expectString(args.body, "body");
  if (!body.trim()) throw invalidInput("body must be non-empty");

  const bodySummary = expectStringOptional(args.bodySummary, "bodySummary");
  const structured = expectStructuredJson(args.structuredJson);
  const parentEntryId = expectUuidOptional(args.parentEntryId, "parentEntryId");
  const refs = expectUuidArray(args.refs, "refs");
  const model = expectStringOptional(args.model, "model");
  const inputHash = expectStringOptional(args.inputHash, "inputHash");

  // Memo is state-changing; claims required.
  const claims = expectNonEmptyStringArray(
    structured["claims"],
    "structuredJson.claims",
  );

  // Server-fill claims back into structuredJson with the validated array.
  const enrichedStructured: Record<string, unknown> = {
    ...structured,
    claims,
  };

  const submitArgs: SubmitEntryArgs = {
    projectId,
    kind: "memo",
    body,
    bodySummary,
    structuredJson: enrichedStructured,
    parentEntryId,
    refs,
    model,
    inputHash,
  };

  return submitEntry(db, ctx, submitArgs);
}
