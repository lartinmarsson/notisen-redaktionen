CREATE TABLE "bot_instruction_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"instructions" text,
	"change" text NOT NULL,
	"restored_from" integer,
	"proposal_id" uuid,
	"author_type" text NOT NULL,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "improvement_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"reflection_id" uuid,
	"run_id" uuid,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"reason" text NOT NULL,
	"run_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposed" jsonb NOT NULL,
	"applied_change" jsonb,
	"before" jsonb,
	"tainted" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"snoozed_until" timestamp with time zone,
	"dismiss_reason" text,
	"dedupe_key" text NOT NULL,
	"applied" jsonb,
	"decided_at" timestamp with time zone,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reflections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"manual" boolean DEFAULT false NOT NULL,
	"run_id" uuid,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"material" text,
	"summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tool_wishes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"proposal_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"why" text NOT NULL,
	"owner_is_admin" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "reflection_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "reflection_day" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "reflection_time" text DEFAULT '15:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "reflection_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "reflection_last_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "important" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "important" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_status" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_model_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_model_name" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_provider_name" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "answer_provider_name" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_remarks" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_corrected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "reflection_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "stop_kind" text;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "important" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "review_model_id" uuid;--> statement-breakpoint
ALTER TABLE "bot_instruction_versions" ADD CONSTRAINT "bot_instruction_versions_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_instruction_versions" ADD CONSTRAINT "bot_instruction_versions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_proposals" ADD CONSTRAINT "improvement_proposals_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_proposals" ADD CONSTRAINT "improvement_proposals_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_proposals" ADD CONSTRAINT "improvement_proposals_reflection_id_reflections_id_fk" FOREIGN KEY ("reflection_id") REFERENCES "public"."reflections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_proposals" ADD CONSTRAINT "improvement_proposals_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reflections" ADD CONSTRAINT "reflections_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reflections" ADD CONSTRAINT "reflections_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reflections" ADD CONSTRAINT "reflections_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_wishes" ADD CONSTRAINT "tool_wishes_proposal_id_improvement_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."improvement_proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_wishes" ADD CONSTRAINT "tool_wishes_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_wishes" ADD CONSTRAINT "tool_wishes_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_wishes" ADD CONSTRAINT "tool_wishes_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_instruction_versions_uq" ON "bot_instruction_versions" USING btree ("bot_id","version");--> statement-breakpoint
CREATE INDEX "improvement_proposals_bot_idx" ON "improvement_proposals" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "improvement_proposals_owner_status_idx" ON "improvement_proposals" USING btree ("owner_id","status");--> statement-breakpoint
CREATE INDEX "reflections_bot_created_idx" ON "reflections" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "tool_wishes_status_idx" ON "tool_wishes" USING btree ("status");--> statement-breakpoint
-- Backfill (hand-written): runs stopped before stop_kind existed. "Stoppad" was the status line only for a stop by the owner (or a deleted bot, whose runs are gone).
UPDATE "runs" SET "stop_kind" = 'user' WHERE "status" = 'stopped' AND "status_line" = 'Stoppad' AND "stop_kind" IS NULL;