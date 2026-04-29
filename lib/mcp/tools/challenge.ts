/**
 * council.challenge — current agent files a structured objection.
 *
 * Wraps submitEntry with kind='review'. Per spec §8 invariant #2,
 * every challenge MUST target a specific entry. structuredJson must
 * carry a non-empty `challenges[]` array, each with:
 *   - target_entry_id (UUID, must live in this project)
 *   - severity ∈ {blocker, medium, nit}
 *   - text (non-empty)
 *
 * Optional `agreement` field: 'agree' | 'partial' | 'disagree' |
 * 'abstain'. When set, expresses the reviewer's overall stance on the
 * targeted entry.
 *
 * Wire shape:
 *
 *   {
 *     projectId: string,
 *     targetEntryId: string,        // primary target (entry-level)
 *     body: string,
 *     bodySummary?: string,
 *     structuredJson: {
 *       agreement?: 'agree'|'partial'|'disagree'|'abstain',
 *       challenges: [
 *         {
 *           target_entry_id: string,
 *           severity: 'blocker'|'medium'|'nit',
 *           text: string,
 *           proposed_resolution?: string
 *         },
 *         ...
 *       ]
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
} from "../validate";
import { resolveProjectId } from "../active-project";

const SEVERITY = ["blocker", "medium", "nit"] as const;
type Severity = (typeof SEVERITY)[number];

const AGREEMENT = ["agree", "partial", "disagree", "abstain"] as const;
type Agreement = (typeof AGREEMENT)[number];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const challengeInputShape = {
  projectId: z.unknown().optional(),
  targetEntryId: z.unknown(),
  body: z.unknown(),
  bodySummary: z.unknown().optional(),
  structuredJson: z.unknown().optional(),
  model: z.unknown().optional(),
  inputHash: z.unknown().optional(),
} as const;

type ChallengeArgs = {
  projectId?: unknown;
  targetEntryId?: unknown;
  body?: unknown;
  bodySummary?: unknown;
  structuredJson?: unknown;
  model?: unknown;
  inputHash?: unknown;
};

export type ChallengeOutput = { entry: EntryRow };

type ParsedChallenge = {
  target_entry_id: string;
  severity: Severity;
  text: string;
  proposed_resolution?: string;
};

function parseChallenges(value: unknown): ParsedChallenge[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalidInput(
      "structuredJson.challenges must be a non-empty array",
    );
  }
  return value.map((raw, i) => {
    if (typeof raw !== "object" || raw === null) {
      throw invalidInput(`structuredJson.challenges[${i}] must be an object`);
    }
    const c = raw as Record<string, unknown>;
    const target = c["target_entry_id"];
    if (typeof target !== "string" || !UUID_RE.test(target)) {
      throw invalidInput(
        `structuredJson.challenges[${i}].target_entry_id must be a UUID`,
      );
    }
    const severity = c["severity"];
    if (
      typeof severity !== "string" ||
      !(SEVERITY as readonly string[]).includes(severity)
    ) {
      throw invalidInput(
        `structuredJson.challenges[${i}].severity must be one of: ${SEVERITY.join(", ")}`,
      );
    }
    const text = c["text"];
    if (typeof text !== "string" || !text.trim()) {
      throw invalidInput(
        `structuredJson.challenges[${i}].text must be non-empty`,
      );
    }
    const proposed = c["proposed_resolution"];
    if (proposed !== undefined && typeof proposed !== "string") {
      throw invalidInput(
        `structuredJson.challenges[${i}].proposed_resolution must be a string if set`,
      );
    }
    return {
      target_entry_id: target,
      severity: severity as Severity,
      text,
      ...(typeof proposed === "string" ? { proposed_resolution: proposed } : {}),
    };
  });
}

function parseAgreement(value: unknown): Agreement | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "string" ||
    !(AGREEMENT as readonly string[]).includes(value)
  ) {
    throw invalidInput(
      `structuredJson.agreement must be one of: ${AGREEMENT.join(", ")}`,
    );
  }
  return value as Agreement;
}

export async function challenge(
  db: DB,
  ctx: CouncilAuthContext,
  args: ChallengeArgs,
): Promise<ChallengeOutput> {
  const projectId = resolveProjectId(args.projectId);
  const targetEntryId = expectUuid(args.targetEntryId, "targetEntryId");
  const body = expectString(args.body, "body");
  if (!body.trim()) throw invalidInput("body must be non-empty");
  const bodySummary = expectStringOptional(args.bodySummary, "bodySummary");
  const structured = expectStructuredJson(args.structuredJson);

  const challenges = parseChallenges(structured["challenges"]);
  const agreement = parseAgreement(structured["agreement"]);

  // Verb-layer same-project check on every per-challenge target.
  // The substrate composite FK only protects entry.target_entry_id
  // (top-level column); references inside structuredJson are JSONB
  // and the DB cannot verify them. Without this loop, an agent could
  // submit a review whose top-level target is valid while individual
  // challenges point at non-existent or cross-project UUIDs —
  // corrupting challenge traceability before handoff sees it.
  for (let i = 0; i < challenges.length; i++) {
    await assertEntryInProject(
      db,
      challenges[i]!.target_entry_id,
      projectId,
      `structuredJson.challenges[${i}].target_entry_id`,
    );
  }

  const enrichedStructured: Record<string, unknown> = {
    ...structured,
    challenges,
    ...(agreement ? { agreement } : {}),
  };

  const submitArgs: SubmitEntryArgs = {
    projectId,
    kind: "review",
    body,
    bodySummary,
    structuredJson: enrichedStructured,
    targetEntryId,
    model: expectStringOptional(args.model, "model"),
    inputHash: expectStringOptional(args.inputHash, "inputHash"),
  };
  return submitEntry(db, ctx, submitArgs);
}
