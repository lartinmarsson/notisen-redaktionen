CREATE TABLE "board_trigger_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"board_post_id" uuid NOT NULL,
	"post_title" text NOT NULL,
	"chain" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"run_id" uuid,
	"cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL,
	"result" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "board_triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"task" text NOT NULL,
	"filter" jsonb NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"last_event_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "briefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid,
	"run_id" uuid,
	"message_id" uuid,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"data" jsonb NOT NULL,
	"cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL,
	"manual" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"link_type" text,
	"link_id" uuid,
	"urgent" boolean DEFAULT false NOT NULL,
	"delivered_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "suggestion_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"text" text NOT NULL,
	"suggestion_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"scan_run_id" uuid,
	"title" text NOT NULL,
	"why" text NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"action" text NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"urgent_reason" text,
	"importance" integer DEFAULT 2 NOT NULL,
	"board_post_id" uuid,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	"day" text NOT NULL,
	"delivered_at" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"run_id" uuid,
	"routine_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "trigger_chain" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "scan_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "scan_schedule" jsonb;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "scan_anchor_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "scan_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "scan_last_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "scan_board_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "proactive_budget_usd" numeric(14, 6) DEFAULT 1;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "proactive_paused_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "urgent_rule" text;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "notification_kinds" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "suggestion_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "brief_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "board_trigger_id" uuid;--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "suggestion_id" uuid;--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "requested_tier" text;--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "brief_id" uuid;--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "board_trigger_event_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "suggestion_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "brief_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "board_trigger_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "board_trigger_event_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "manual" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "work_hours" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notification_kinds" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brief_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brief_time" text DEFAULT '07:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brief_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brief_last_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "board_trigger_events" ADD CONSTRAINT "board_trigger_events_trigger_id_board_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."board_triggers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_trigger_events" ADD CONSTRAINT "board_trigger_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_triggers" ADD CONSTRAINT "board_triggers_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_triggers" ADD CONSTRAINT "board_triggers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "briefs" ADD CONSTRAINT "briefs_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestion_rules" ADD CONSTRAINT "suggestion_rules_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestion_rules" ADD CONSTRAINT "suggestion_rules_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "board_trigger_events_post_uq" ON "board_trigger_events" USING btree ("trigger_id","board_post_id");--> statement-breakpoint
CREATE INDEX "board_trigger_events_created_idx" ON "board_trigger_events" USING btree ("trigger_id","created_at");--> statement-breakpoint
CREATE INDEX "board_triggers_bot_idx" ON "board_triggers" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "briefs_user_created_idx" ON "briefs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_user_delivered_idx" ON "notifications" USING btree ("user_id","delivered_at");--> statement-breakpoint
CREATE INDEX "notifications_held_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."delivered_at" is null;--> statement-breakpoint
CREATE INDEX "suggestion_rules_bot_idx" ON "suggestion_rules" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "suggestions_bot_created_idx" ON "suggestions" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "suggestions_owner_status_idx" ON "suggestions" USING btree ("owner_id","status");--> statement-breakpoint
CREATE INDEX "suggestions_scan_idx" ON "suggestions" USING btree ("scan_run_id");