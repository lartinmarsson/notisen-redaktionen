CREATE TABLE "bot_ask_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"subject_bot_id" uuid,
	"subject_user_id" uuid,
	"rule" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exchanges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text DEFAULT 'ask' NOT NULL,
	"asker_bot_id" uuid NOT NULL,
	"asker_owner_id" uuid NOT NULL,
	"asker_run_id" uuid,
	"asker_tool_call_id" uuid,
	"target_bot_id" uuid NOT NULL,
	"target_owner_id" uuid NOT NULL,
	"thread_id" uuid,
	"target_run_id" uuid,
	"question" text NOT NULL,
	"context" text,
	"chain" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"depth" integer NOT NULL,
	"cross_owner" boolean NOT NULL,
	"status" text NOT NULL,
	"answer" text,
	"decline_reason" text,
	"status_message" text,
	"error_code" text,
	"cost_usd" numeric(14, 6) DEFAULT 0 NOT NULL,
	"permission_decided_by" uuid,
	"permission_decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "exchange_id" uuid;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "ask_policy" text DEFAULT 'ask' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "exchange_id" uuid;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD COLUMN "exchange_id" uuid;--> statement-breakpoint
ALTER TABLE "bot_ask_entries" ADD CONSTRAINT "bot_ask_entries_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_ask_entries" ADD CONSTRAINT "bot_ask_entries_subject_bot_id_bots_id_fk" FOREIGN KEY ("subject_bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_ask_entries" ADD CONSTRAINT "bot_ask_entries_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_ask_entries" ADD CONSTRAINT "bot_ask_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_asker_bot_id_bots_id_fk" FOREIGN KEY ("asker_bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_asker_owner_id_users_id_fk" FOREIGN KEY ("asker_owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_asker_run_id_runs_id_fk" FOREIGN KEY ("asker_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_target_bot_id_bots_id_fk" FOREIGN KEY ("target_bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_target_owner_id_users_id_fk" FOREIGN KEY ("target_owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_target_run_id_runs_id_fk" FOREIGN KEY ("target_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exchanges" ADD CONSTRAINT "exchanges_permission_decided_by_users_id_fk" FOREIGN KEY ("permission_decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_ask_entries_bot_uq" ON "bot_ask_entries" USING btree ("bot_id","subject_bot_id") WHERE "bot_ask_entries"."subject_bot_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_ask_entries_user_uq" ON "bot_ask_entries" USING btree ("bot_id","subject_user_id") WHERE "bot_ask_entries"."subject_user_id" is not null;--> statement-breakpoint
CREATE INDEX "exchanges_asker_bot_idx" ON "exchanges" USING btree ("asker_bot_id","created_at");--> statement-breakpoint
CREATE INDEX "exchanges_target_bot_idx" ON "exchanges" USING btree ("target_bot_id","created_at");--> statement-breakpoint
CREATE INDEX "exchanges_open_idx" ON "exchanges" USING btree ("status") WHERE "exchanges"."status" in ('awaiting_permission', 'running');