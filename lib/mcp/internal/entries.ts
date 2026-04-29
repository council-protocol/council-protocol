/**
 * Council MCP — internal entry-write helper.
 *
 * NOT exposed as a public MCP tool. The 5 public tools
 * (council.respond, council.challenge, council.revise plus principal
 * directive in C4) wrap this with kind-specific validation.
 *
 * Substrate guarantees this layer enforces:
 *   1. caller must be authenticated
 *   2. project must be owned by the caller's principal
 *   3. parent_entry_id and target_entry_id (if provided) must exist
 *      in the same project (verb-layer check; DB composite FK is the
 *      ultimate floor)
 *   4. actor_id and actor_kind are SERVER-RESOLVED from the auth
 *      context — input fields are ignored
 *   5. claims-required for state-changing kinds (draft/revision/memo)
 *      is enforced by the per-kind public wrapper, not here, because
 *      'directive' (principal) and 'review' (challenges only) do not
 *      need claims.
 */
import { and, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { entry, project } from "@/lib/db/schema";
import type { CouncilAuthContext } from "../auth";
import { requireAuthenticated } from "../auth";
import { invalidInput, notFound } from "../errors";

export type EntryKind =
  | "directive"
  | "draft"
  | "review"
  | "revision"
  | "memo"
  | "import"
  | "note";

export type SubmitEntryArgs = {
  projectId: string;
  kind: EntryKind;
  body: string;
  bodySummary?: string;
  structuredJson?: Record<string, unknown>;
  parentEntryId?: string;
  targetEntryId?: string;
  refs?: string[];
  model?: string;
  inputHash?: string;
};

export type EntryRow = typeof entry.$inferSelect;

export async function submitEntry(
  db: DB,
  ctx: CouncilAuthContext,
  args: SubmitEntryArgs,
): Promise<{ entry: EntryRow }> {
  requireAuthenticated(ctx);

  // Project must be owned by the principal — cross-principal access
  // collapses to not_found (privacy: existence is not disclosed).
  await loadOwnedProject(db, ctx, args.projectId);

  if (args.parentEntryId) {
    await assertEntryInProject(
      db,
      args.parentEntryId,
      args.projectId,
      "parentEntryId",
    );
  }
  if (args.targetEntryId) {
    await assertEntryInProject(
      db,
      args.targetEntryId,
      args.projectId,
      "targetEntryId",
    );
  }
  if (args.refs && args.refs.length > 0) {
    for (let i = 0; i < args.refs.length; i++) {
      await assertEntryInProject(
        db,
        args.refs[i]!,
        args.projectId,
        `refs[${i}]`,
      );
    }
  }

  const [inserted] = await db
    .insert(entry)
    .values({
      projectId: args.projectId,
      actorId: ctx.delegateAgent.id,
      actorKind: ctx.actorKind === "principal" ? "principal" : "delegate",
      kind: args.kind,
      body: args.body,
      bodySummary: args.bodySummary ?? null,
      structuredJson: args.structuredJson ?? {},
      parentEntryId: args.parentEntryId ?? null,
      targetEntryId: args.targetEntryId ?? null,
      refs: args.refs ?? [],
      model: args.model ?? null,
      inputHash: args.inputHash ?? null,
    })
    .returning();

  if (!inserted) {
    throw new Error("submitEntry: INSERT returned no row");
  }
  return { entry: inserted };
}

async function loadOwnedProject(
  db: DB,
  ctx: CouncilAuthContext,
  projectId: string,
): Promise<typeof project.$inferSelect> {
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

/**
 * Verb-layer check: an entry id resolves to a row in this project.
 *
 * Substrate composite FKs only reach into top-level entry columns
 * (parent_entry_id, target_entry_id). References inside JSONB
 * (challenges[*].target_entry_id, resolves_entry_ids[]) need to be
 * verified at write time or they let agents corrupt traceability —
 * a challenge can point at a non-existent or cross-project UUID and
 * nothing rejects it before handoff/closure.
 *
 * Optional `allowedKinds` further requires the referenced entry's
 * kind to be in the set. Use cases:
 *   - revise resolves: only accept references to kind='review'
 *     (a revision resolves objections, not drafts)
 *   - challenge per-challenge target: any kind in this project is
 *     fine (you can object to any prior entry)
 *
 * Exported because tools/challenge.ts and tools/revise.ts call it
 * to validate JSONB-nested references that the DB layer cannot.
 */
export async function assertEntryInProject(
  db: DB,
  entryId: string,
  projectId: string,
  fieldName: string,
  opts?: { allowedKinds?: readonly EntryKind[] },
): Promise<void> {
  const [e] = await db
    .select({ id: entry.id, kind: entry.kind })
    .from(entry)
    .where(and(eq(entry.id, entryId), eq(entry.projectId, projectId)))
    .limit(1);
  if (!e) {
    throw invalidInput(
      `${fieldName} (${entryId}) does not exist in project (${projectId})`,
    );
  }
  if (opts?.allowedKinds && !opts.allowedKinds.includes(e.kind)) {
    throw invalidInput(
      `${fieldName} (${entryId}) must reference an entry of kind: ${opts.allowedKinds.join(", ")} (got: ${e.kind})`,
    );
  }
}
