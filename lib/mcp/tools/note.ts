/**
 * council.note — record a context-share fragment.
 *
 * The lightweight "the meeting heard this" record. Use when the
 * principal (or an agent) communicates substantive content that the
 * OTHER windows must see on next handoff, but where the content is
 * NOT a draft / challenge / revision / memo / closure.
 *
 * Examples:
 *   - principal types in Claude window: "X is actually the key
 *     constraint" → Claude calls council.note before continuing
 *     so Codex sees X on next handoff
 *   - agent observes a non-formal but relevant pattern in the source
 *     material → records it as a note rather than a draft
 *
 * Design choices (per Hui's spec):
 *   - body required, claims NOT required (that's the whole point —
 *     it's lighter than respond)
 *   - kind='note' is NOT state-changing; the C1 invariant
 *     "state-changing entries require non-empty claims" therefore
 *     does not apply
 *   - free of parent/target wiring (notes don't resolve or attack
 *     other entries — they sit alongside)
 *   - actor is whoever is calling: principal via the bridge, agent
 *     via MCP. Same wire shape both ways; substrate fills actor_kind
 *     from the auth context.
 *
 * Wire shape (camelCase top-level, snake_case inside structuredJson):
 *
 *   {
 *     projectId?: string,            // optional; falls back to pointer
 *     body: string,                  // the note text
 *     bodySummary?: string,
 *     structuredJson?: {
 *       context_share?: boolean,     // hint for handoff renderer
 *       speaker?: string,            // free-form: "principal", agent label, alias
 *       ...arbitrary fields
 *     },
 *     refs?: string[]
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
import { resolveProjectId } from "../active-project";
import { invalidInput } from "../errors";
import {
  expectString,
  expectStringOptional,
  expectStructuredJson,
  expectUuidArray,
} from "../validate";

export const noteInputShape = {
  projectId: z.unknown().optional(),
  body: z.unknown(),
  bodySummary: z.unknown().optional(),
  structuredJson: z.unknown().optional(),
  refs: z.unknown().optional(),
  model: z.unknown().optional(),
  inputHash: z.unknown().optional(),
} as const;

type NoteArgs = {
  projectId?: unknown;
  body?: unknown;
  bodySummary?: unknown;
  structuredJson?: unknown;
  refs?: unknown;
  model?: unknown;
  inputHash?: unknown;
};

export type NoteOutput = { entry: EntryRow };

export async function note(
  db: DB,
  ctx: CouncilAuthContext,
  args: NoteArgs,
): Promise<NoteOutput> {
  const projectId = resolveProjectId(args.projectId);
  const body = expectString(args.body, "body");
  if (!body.trim()) throw invalidInput("body must be non-empty");

  const bodySummary = expectStringOptional(args.bodySummary, "bodySummary");
  const structured = expectStructuredJson(args.structuredJson);
  const refs = expectUuidArray(args.refs, "refs");
  const model = expectStringOptional(args.model, "model");
  const inputHash = expectStringOptional(args.inputHash, "inputHash");

  const submitArgs: SubmitEntryArgs = {
    projectId,
    kind: "note",
    body,
    bodySummary,
    structuredJson: structured,
    refs,
    model,
    inputHash,
  };

  return submitEntry(db, ctx, submitArgs);
}
