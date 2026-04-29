/**
 * Council ledger — substrate schema (C1).
 *
 * Five tables: users, agent_identity, project, entry, decision.
 * Eight load-bearing constraints (per docs/spec.md §8):
 *   1. state-changing entries require non-empty claims (verb-layer; C2)
 *   2. challenges target specific entries (verb-layer; C2)
 *   3. revisions declare what they resolve (verb-layer; C2)
 *   4. principal_approved requires principal actor (DB CHECK; C1)
 *   5. overrule is visible in audit trail (closure_type column; C1)
 *   6. do-not-relitigate + what-would-reopen carry forward (handoff; C3)
 *   7. same-project references enforced (composite FKs; C1)
 *   8. internal IDs may be UUIDs; render shows C1/O1/R1/D1 (C3)
 *
 * Closure type is nullable on agent_provisional rows (proposals are
 * not closures); required on principal_approved rows.
 */
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  boolean,
  jsonb,
  uniqueIndex,
  index,
  foreignKey,
  check,
  unique,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const actorKindEnum = pgEnum("actor_kind", ["delegate", "principal"]);

export const agentKindEnum = pgEnum("agent_kind", [
  "human",
  "llm_agent",
  "hybrid",
]);

export const entryKindEnum = pgEnum("entry_kind", [
  "directive",
  "draft",
  "review",
  "revision",
  "memo",
  "import",
  // 'note' is a context-share entry: principal or agent recording a
  // substantive observation/clarification so the OTHER windows see it
  // on next handoff. Not state-changing — claims not required, never
  // a draft, challenge, memo, or closure. The minimal "the meeting
  // heard this" record. Spec §5.x + §11 (revised).
  "note",
]);

export const decisionKindEnum = pgEnum("decision_kind", [
  "agent_provisional",
  "principal_approved",
]);

export const closureTypeEnum = pgEnum("closure_type", ["normal", "overrule"]);

export const projectStatusEnum = pgEnum("project_status", [
  "active",
  "paused",
  "closed",
]);

// ---------------------------------------------------------------------------
// users
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  tz: text("tz").notNull().default("UTC"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---------------------------------------------------------------------------
// agent_identity
// ---------------------------------------------------------------------------
//
// Two partial unique indexes:
//   - one hybrid agent per user (legacy fallback when COUNCIL_MCP_AGENT_LABEL
//     is unset)
//   - one llm_agent row per (owner, label), so claude-code and codex-cli
//     get distinct actor_id rows but starting Claude Code twice doesn't
//     create duplicates

export const agentIdentity = pgTable(
  "agent_identity",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    label: text("label").notNull(),
    kind: agentKindEnum("kind").notNull(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    hybridUniq: uniqueIndex("agent_identity_owner_hybrid_uniq")
      .on(t.ownerUserId)
      .where(sql`${t.kind} = 'hybrid'`),
    llmLabelUniq: uniqueIndex("agent_identity_owner_kind_label_uniq")
      .on(t.ownerUserId, t.label)
      .where(sql`${t.kind} = 'llm_agent'`),
  }),
);

// ---------------------------------------------------------------------------
// project
// ---------------------------------------------------------------------------

export const project = pgTable(
  "project",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    principalUserId: uuid("principal_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    // 'council' is the only MVP pattern; 'pair' lands when iteration_loop
    // earns its way back via dogfood.
    pattern: text("pattern").notNull().default("council"),
    status: projectStatusEnum("status").notNull().default("active"),
    // current_canonical_entry_id is a soft hint to the latest memo-as-truth.
    // Kept nullable + no FK to avoid circular references; verb layer fills.
    currentCanonicalEntryId: uuid("current_canonical_entry_id"),
    private: boolean("private").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // Idempotency anchor for /council "topic" — same (principal, key) is
    // the same project.
    principalKeyUniq: unique("project_principal_key_uniq").on(
      t.principalUserId,
      t.key,
    ),
  }),
);

// ---------------------------------------------------------------------------
// entry
// ---------------------------------------------------------------------------
//
// Composite same-project FKs:
//   - parent_entry_id refs another entry within THIS project
//   - target_entry_id refs another entry within THIS project
// Implementation: an entry's (id, project_id) is unique (id is PK, but
// we need the pair as a referenceable target). parent_entry_id +
// project_id together reference (id, project_id), enforcing same-project.

export const entry = pgTable(
  "entry",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => agentIdentity.id),
    actorKind: actorKindEnum("actor_kind").notNull(),
    kind: entryKindEnum("kind").notNull(),
    body: text("body").notNull(),
    bodySummary: text("body_summary"),
    structuredJson: jsonb("structured_json").notNull().default(sql`'{}'::jsonb`),
    parentEntryId: uuid("parent_entry_id"),
    targetEntryId: uuid("target_entry_id"),
    refs: uuid("refs").array().notNull().default(sql`'{}'::uuid[]`),
    model: text("model"),
    inputHash: text("input_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // Make (id, project_id) unique-referenceable for composite FKs.
    idProjectUniq: unique("entry_id_project_uniq").on(t.id, t.projectId),
    // parent_entry_id + project_id refers to entry(id, project_id).
    // Enforces: parent must live in the same project as this entry.
    // ON DELETE RESTRICT (not SET NULL): the FK includes project_id,
    // which is NOT NULL — Postgres SET NULL would try to null both
    // columns and fail. Entries are append-only audit; deleting a
    // referenced entry is an error, not a silent re-parent.
    parentSameProject: foreignKey({
      columns: [t.parentEntryId, t.projectId],
      foreignColumns: [t.id, t.projectId],
      name: "entry_parent_same_project_fk",
    }).onDelete("restrict"),
    // target_entry_id + project_id same-project enforcement; same
    // RESTRICT reasoning as parent above.
    targetSameProject: foreignKey({
      columns: [t.targetEntryId, t.projectId],
      foreignColumns: [t.id, t.projectId],
      name: "entry_target_same_project_fk",
    }).onDelete("restrict"),
    // Hot path: list a project's entries newest-first.
    projectCreatedIdx: index("entry_project_created_idx").on(
      t.projectId,
      t.createdAt,
    ),
  }),
);

// ---------------------------------------------------------------------------
// decision
// ---------------------------------------------------------------------------
//
// Two CHECK constraints:
//   - principal_approved closures must come from a principal actor
//   - principal_approved closures must carry a closure_type
//
// closure_type is nullable on agent_provisional proposals (a proposal
// is not yet a closure).

export const decision = pgTable(
  "decision",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => project.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => agentIdentity.id),
    actorKind: actorKindEnum("actor_kind").notNull(),
    kind: decisionKindEnum("kind").notNull(),
    targetEntryId: uuid("target_entry_id"),
    endorsedPoints: text("endorsed_points")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    rejectedPoints: text("rejected_points")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    unresolvedPoints: text("unresolved_points")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    doNotRelitigate: text("do_not_relitigate")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    currentCut: text("current_cut"),
    whatWouldReopen: text("what_would_reopen").notNull(),
    rationale: text("rationale"),
    closureType: closureTypeEnum("closure_type"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // Same-project enforcement: target_entry_id must be in this project.
    // ON DELETE RESTRICT — composite FK includes project_id (NOT NULL),
    // and decisions are audit records that should never silently lose
    // their target.
    targetSameProject: foreignKey({
      columns: [t.targetEntryId, t.projectId],
      foreignColumns: [entry.id, entry.projectId],
      name: "decision_target_same_project_fk",
    }).onDelete("restrict"),
    // Principal-supremacy invariant: only principal actors may close.
    principalApprovalRequiresPrincipalActor: check(
      "decision_principal_approval_requires_principal_actor",
      sql`(${t.kind} = 'principal_approved' AND ${t.actorKind} = 'principal')
          OR ${t.kind} = 'agent_provisional'`,
    ),
    // Closure-type symmetry on the kind axis:
    //   principal_approved  ⇒  closure_type IS NOT NULL
    //   agent_provisional   ⇒  closure_type IS NULL
    // A proposal is structurally not a closure; it must not pre-stamp a
    // closure shape. This blocks delegate agents from sneaking
    // closure-shaped state through the proposal path.
    closureTypeMatchesKind: check(
      "decision_closure_type_matches_kind",
      sql`(${t.kind} = 'principal_approved' AND ${t.closureType} IS NOT NULL)
          OR (${t.kind} = 'agent_provisional' AND ${t.closureType} IS NULL)`,
    ),
    // Hot path: latest decision for a project.
    projectCreatedIdx: index("decision_project_created_idx").on(
      t.projectId,
      t.createdAt,
    ),
  }),
);

// ---------------------------------------------------------------------------
// Schema collection (for drizzle-kit + tests)
// ---------------------------------------------------------------------------

export const schema = {
  users,
  agentIdentity,
  project,
  entry,
  decision,
  // Enums (drizzle-kit picks these up automatically):
  actorKindEnum,
  agentKindEnum,
  entryKindEnum,
  decisionKindEnum,
  closureTypeEnum,
  projectStatusEnum,
};
