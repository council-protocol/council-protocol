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
 * Design choices (per the Council spec):
 *   - body required, claims NOT required (that's the whole point —
 *     it's lighter than respond)
 *   - kind='note' is NOT state-changing; the state-changing-entry invariant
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
  expectEnum,
} from "../validate";

const NOTE_TYPES = ["principal_context", "agent_utterance"] as const;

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

  // Required: note_type ∈ {principal_context, agent_utterance}.
  // Without this, handoff render can't tag the line and the operator
  // sees an unlabeled entry — defeats the cross-window-context point.
  const rawNoteType = structured["note_type"];
  if (rawNoteType === undefined) {
    throw invalidInput(
      "structuredJson.note_type is required: 'principal_context' (mirroring the principal's substantive turn) or 'agent_utterance' (mirroring your own substantive reply BEFORE you send it)",
    );
  }
  const noteType = expectEnum(rawNoteType, NOTE_TYPES, "structuredJson.note_type");

  // Auto-fill speaker_alias from auth context when the agent forgets.
  // The delegate path always has a label (claude-code, codex-cli, or
  // a custom agent identity); falling back to that beats rendering
  // "(?)" in the Recent context section.
  const rawSpeaker = structured["speaker_alias"];
  const speakerAlias =
    typeof rawSpeaker === "string" && rawSpeaker.trim()
      ? rawSpeaker.trim()
      : (ctx.delegateAgent?.label ?? "agent");

  const enrichedStructured: Record<string, unknown> = {
    ...structured,
    note_type: noteType,
    speaker_alias: speakerAlias,
    context_share: true,
  };

  const submitArgs: SubmitEntryArgs = {
    projectId,
    kind: "note",
    body,
    bodySummary,
    structuredJson: enrichedStructured,
    refs,
    model,
    inputHash,
  };

  return submitEntry(db, ctx, submitArgs);
}
