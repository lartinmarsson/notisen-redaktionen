CREATE TABLE "routine_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"routine_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"scheduled_for" timestamp with time zone NOT NULL,
	"run_id" uuid,
	"cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL,
	"result" text,
	"error" text,
	"delivered_to" text,
	"board_post_id" uuid,
	"delivery_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "routines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"task" text NOT NULL,
	"source_text" text,
	"schedule" jsonb NOT NULL,
	"anchor_at" timestamp with time zone NOT NULL,
	"tier" text,
	"model_id" uuid,
	"delivery" text DEFAULT 'thread' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"paused_reason" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"proposed_by_bot" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"test" boolean DEFAULT false NOT NULL,
	"body" text NOT NULL,
	"body_bytes" integer NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"run_id" uuid,
	"cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL,
	"result" text,
	"error" text,
	"received_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"task" text NOT NULL,
	"secret_enc" text NOT NULL,
	"secret_created_at" timestamp with time zone NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"max_per_hour" integer DEFAULT 60 NOT NULL,
	"last_event_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "routine_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "webhook_id" uuid;--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "routine_run_id" uuid;--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "webhook_event_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "routine_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "routine_run_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "webhook_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "webhook_event_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "check_status" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "check_note" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "check_cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "escalated_tier" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "escalated_model_name" text;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routine_runs" ADD CONSTRAINT "routine_runs_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_model_id_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routine_runs_routine_idx" ON "routine_runs" USING btree ("routine_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "routine_runs_one_active_uq" ON "routine_runs" USING btree ("routine_id") WHERE "routine_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "routines_bot_idx" ON "routines" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "routines_due_idx" ON "routines" USING btree ("next_run_at") WHERE "routines"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_events_event_uq" ON "webhook_events" USING btree ("webhook_id","event_id");--> statement-breakpoint
CREATE INDEX "webhook_events_received_idx" ON "webhook_events" USING btree ("webhook_id","received_at");--> statement-breakpoint
CREATE INDEX "webhooks_bot_idx" ON "webhooks" USING btree ("bot_id");