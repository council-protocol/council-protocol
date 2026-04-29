/**
 * council.respond — current agent contributes a draft.
 *
 * Wraps the internal submitEntry helper with kind='draft'. Enforces
 * the "respond is not free chat" rule from spec §5.2: structuredJson
 * MUST carry at least one structured state change. For council.respond
 * specifically, that means non-empty `claims`.
 *
 * Wire shape (camelCase top-level, snake_case inside structuredJson):
 *
 *   {
 *     projectId: string,
 *     body: string,
 *     bodySummary?: string,
 *     structuredJson: {
 *       claims: string[],          // non-empty; at least one claim
 *       options?: unknown[],       // free-form per pattern
 *       preferred_option?: string,
 *       agrees_with_entry_ids?: string[],
 *       phase?: 'diverge'|'converge'|'address'|'summarize'
 *     },
 *     parentEntryId?: string,
 *     refs?: string[],
 *     model?: string,
 *     inputHash?: string
 *   }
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

export const respondInputShape = {
  projectId: z.unknown().optional(),
  body: z.unknown(),
  bodySummary: z.unknown().optional(),
  structuredJson: z.unknown().optional(),
  parentEntryId: z.unknown().optional(),
  refs: z.unknown().optional(),
  model: z.unknown().optional(),
  inputHash: z.unknown().optional(),
} as const;

type RespondArgs = {
  projectId?: unknown;
  body?: unknown;
  bodySummary?: unknown;
  structuredJson?: unknown;
  parentEntryId?: unknown;
  refs?: unknown;
  model?: unknown;
  inputHash?: unknown;
};

export type RespondOutput = { entry: EntryRow };

export async function respond(
  db: DB,
  ctx: CouncilAuthContext,
  args: RespondArgs,
): Promise<RespondOutput> {
  const projectId = resolveProjectId(args.projectId);
  const body = expectString(args.body, "body");
  if (!body.trim()) throw invalidInput("body must be non-empty");

  const bodySummary = expectStringOptional(args.bodySummary, "bodySummary");
  const structured = expectStructuredJson(args.structuredJson);
  const parentEntryId = expectUuidOptional(args.parentEntryId, "parentEntryId");
  const refs = expectUuidArray(args.refs, "refs");
  const model = expectStringOptional(args.model, "model");
  const inputHash = expectStringOptional(args.inputHash, "inputHash");

  // /council respond is not free chat — claims required (spec §5.2).
  // The exact "structured state change" check is per-tool: respond
  // requires claims; challenge requires challenges; revise requires
  // resolves_entry_ids + claims. This is the respond branch.
  const claims = expectNonEmptyStringArray(
    structured["claims"],
    "structuredJson.claims",
  );

  // Server-fill: stamp claims back into structuredJson with the
  // validated array so downstream readers see only well-formed data.
  const enrichedStructured: Record<string, unknown> = {
    ...structured,
    claims,
  };

  const submitArgs: SubmitEntryArgs = {
    projectId,
    kind: "draft",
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
