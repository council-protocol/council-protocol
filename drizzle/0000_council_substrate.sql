CREATE TYPE "public"."actor_kind" AS ENUM('delegate', 'principal');--> statement-breakpoint
CREATE TYPE "public"."agent_kind" AS ENUM('human', 'llm_agent', 'hybrid');--> statement-breakpoint
CREATE TYPE "public"."closure_type" AS ENUM('normal', 'overrule');--> statement-breakpoint
CREATE TYPE "public"."decision_kind" AS ENUM('agent_provisional', 'principal_approved');--> statement-breakpoint
CREATE TYPE "public"."entry_kind" AS ENUM('directive', 'draft', 'review', 'revision', 'memo', 'import');--> statement-breakpoint
CREATE TYPE "public"."project_status" AS ENUM('active', 'paused', 'closed');--> statement-breakpoint
CREATE TABLE "agent_identity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" text NOT NULL,
	"kind" "agent_kind" NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "decision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_kind" "actor_kind" NOT NULL,
	"kind" "decision_kind" NOT NULL,
	"target_entry_id" uuid,
	"endorsed_points" text[] DEFAULT '{}'::text[] NOT NULL,
	"rejected_points" text[] DEFAULT '{}'::text[] NOT NULL,
	"unresolved_points" text[] DEFAULT '{}'::text[] NOT NULL,
	"do_not_relitigate" text[] DEFAULT '{}'::text[] NOT NULL,
	"current_cut" text,
	"what_would_reopen" text NOT NULL,
	"rationale" text,
	"closure_type" "closure_type",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decision_principal_approval_requires_principal_actor" CHECK (("decision"."kind" = 'principal_approved' AND "decision"."actor_kind" = 'principal')
          OR "decision"."kind" = 'agent_provisional'),
	CONSTRAINT "decision_closure_type_matches_kind" CHECK (("decision"."kind" = 'principal_approved' AND "decision"."closure_type" IS NOT NULL)
          OR ("decision"."kind" = 'agent_provisional' AND "decision"."closure_type" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_kind" "actor_kind" NOT NULL,
	"kind" "entry_kind" NOT NULL,
	"body" text NOT NULL,
	"body_summary" text,
	"structured_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"parent_entry_id" uuid,
	"target_entry_id" uuid,
	"refs" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"model" text,
	"input_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entry_id_project_uniq" UNIQUE("id","project_id")
);
--> statement-breakpoint
CREATE TABLE "project" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"principal_user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"pattern" text DEFAULT 'council' NOT NULL,
	"status" "project_status" DEFAULT 'active' NOT NULL,
	"current_canonical_entry_id" uuid,
	"private" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_principal_key_uniq" UNIQUE("principal_user_id","key")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"tz" text DEFAULT 'UTC' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "agent_identity" ADD CONSTRAINT "agent_identity_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision" ADD CONSTRAINT "decision_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision" ADD CONSTRAINT "decision_actor_id_agent_identity_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."agent_identity"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision" ADD CONSTRAINT "decision_target_same_project_fk" FOREIGN KEY ("target_entry_id","project_id") REFERENCES "public"."entry"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entry" ADD CONSTRAINT "entry_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entry" ADD CONSTRAINT "entry_actor_id_agent_identity_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."agent_identity"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entry" ADD CONSTRAINT "entry_parent_same_project_fk" FOREIGN KEY ("parent_entry_id","project_id") REFERENCES "public"."entry"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entry" ADD CONSTRAINT "entry_target_same_project_fk" FOREIGN KEY ("target_entry_id","project_id") REFERENCES "public"."entry"("id","project_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project" ADD CONSTRAINT "project_principal_user_id_users_id_fk" FOREIGN KEY ("principal_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_identity_owner_hybrid_uniq" ON "agent_identity" USING btree ("owner_user_id") WHERE "agent_identity"."kind" = 'hybrid';--> statement-breakpoint
CREATE UNIQUE INDEX "agent_identity_owner_kind_label_uniq" ON "agent_identity" USING btree ("owner_user_id","label") WHERE "agent_identity"."kind" = 'llm_agent';--> statement-breakpoint
CREATE INDEX "decision_project_created_idx" ON "decision" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "entry_project_created_idx" ON "entry" USING btree ("project_id","created_at");