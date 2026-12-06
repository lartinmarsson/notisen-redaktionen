CREATE TABLE "connector_trigger_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"items" jsonb NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"run_id" uuid,
	"cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL,
	"result" text,
	"error" text,
	"delivery_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "connector_trigger_items" (
	"trigger_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"event_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_trigger_items_trigger_id_external_id_pk" PRIMARY KEY("trigger_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "connector_trigger_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"tool" text NOT NULL,
	"arguments" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"paths" jsonb NOT NULL,
	"preset" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connector_trigger_written" (
	"trigger_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connector_trigger_written_trigger_id_external_id_pk" PRIMARY KEY("trigger_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "connector_triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"task" text NOT NULL,
	"filter" jsonb NOT NULL,
	"mode" text DEFAULT 'batch' NOT NULL,
	"interval_minutes" integer DEFAULT 15 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"paused_reason" text,
	"pause_note" text,
	"paused_at" timestamp with time zone,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_failure_kind" text,
	"last_poll_at" timestamp with time zone,
	"last_poll_outcome" text,
	"last_error" text,
	"last_ok_poll_at" timestamp with time zone,
	"next_poll_at" timestamp with time zone,
	"baseline_needed" boolean DEFAULT true NOT NULL,
	"watching_since" timestamp with time zone,
	"last_event_at" timestamp with time zone,
	"skill_id" uuid,
	"group_name" text,
	"slack_channel_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trigger_polls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"outcome" text NOT NULL,
	"manual" boolean DEFAULT false NOT NULL,
	"seen" integer DEFAULT 0 NOT NULL,
	"new" integer DEFAULT 0 NOT NULL,
	"fired" integer DEFAULT 0 NOT NULL,
	"skipped" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" text,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "connector_trigger_id" uuid;--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "connector_trigger_event_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "connector_trigger_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "connector_trigger_event_id" uuid;--> statement-breakpoint
ALTER TABLE "connector_trigger_events" ADD CONSTRAINT "connector_trigger_events_trigger_id_connector_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."connector_triggers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_trigger_events" ADD CONSTRAINT "connector_trigger_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_trigger_items" ADD CONSTRAINT "connector_trigger_items_trigger_id_connector_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."connector_triggers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_trigger_sources" ADD CONSTRAINT "connector_trigger_sources_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_trigger_written" ADD CONSTRAINT "connector_trigger_written_trigger_id_connector_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."connector_triggers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_triggers" ADD CONSTRAINT "connector_triggers_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_triggers" ADD CONSTRAINT "connector_triggers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_triggers" ADD CONSTRAINT "connector_triggers_connector_id_connectors_id_fk" FOREIGN KEY ("connector_id") REFERENCES "public"."connectors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trigger_polls" ADD CONSTRAINT "trigger_polls_trigger_id_connector_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."connector_triggers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_trigger_events_created_idx" ON "connector_trigger_events" USING btree ("trigger_id","created_at");--> statement-breakpoint
CREATE INDEX "connector_trigger_items_created_idx" ON "connector_trigger_items" USING btree ("trigger_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "connector_trigger_sources_uq" ON "connector_trigger_sources" USING btree ("connector_id","kind");--> statement-breakpoint
CREATE INDEX "connector_triggers_bot_idx" ON "connector_triggers" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "connector_triggers_due_idx" ON "connector_triggers" USING btree ("next_poll_at") WHERE "connector_triggers"."paused" = false;--> statement-breakpoint
CREATE INDEX "trigger_polls_trigger_idx" ON "trigger_polls" USING btree ("trigger_id","created_at");