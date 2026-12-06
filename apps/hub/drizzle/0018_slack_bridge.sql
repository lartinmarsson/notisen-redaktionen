CREATE TABLE "slack_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"ts" text NOT NULL,
	"decided" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slack_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"app_token_enc" text NOT NULL,
	"bot_token_enc" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'off' NOT NULL,
	"status_reason" text,
	"team_id" text,
	"team_name" text,
	"bot_user_id" text,
	"bot_user_name" text,
	"slack_bot_id" text,
	"can_read_email" boolean DEFAULT false NOT NULL,
	"connected_at" timestamp with time zone,
	"last_event_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_connections_bot_id_unique" UNIQUE("bot_id"),
	CONSTRAINT "slack_connections_bot_user_id_unique" UNIQUE("bot_user_id")
);
--> statement-breakpoint
CREATE TABLE "slack_events" (
	"bot_id" uuid NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slack_events_bot_id_key_pk" PRIMARY KEY("bot_id","key")
);
--> statement-breakpoint
CREATE TABLE "slack_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"slack_thread_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"asker_kind" text NOT NULL,
	"asker_user_id" uuid,
	"asker_bot_id" uuid,
	"asker_name" text NOT NULL,
	"asker_owner_name" text,
	"text" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"run_id" uuid,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slack_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"channel_name" text,
	"is_dm" boolean DEFAULT false NOT NULL,
	"dm_user_id" text,
	"thread_ts" text NOT NULL,
	"title" text NOT NULL,
	"pending_message_id" uuid,
	"loop_stopped" boolean DEFAULT false NOT NULL,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "board_trigger_events" ADD COLUMN "delivery_error" text;--> statement-breakpoint
ALTER TABLE "board_triggers" ADD COLUMN "slack_channel_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "slack" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "slack_ts" text;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "vendor" text;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "vendor_set" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "slack_channel_id" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "review_independence" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "answer_vendor" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "reviewer_vendor" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "slack_thread_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "slack_member_id" text;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "delivery_error" text;--> statement-breakpoint
ALTER TABLE "webhooks" ADD COLUMN "slack_channel_id" text;--> statement-breakpoint
ALTER TABLE "slack_cards" ADD CONSTRAINT "slack_cards_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_connections" ADD CONSTRAINT "slack_connections_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_connections" ADD CONSTRAINT "slack_connections_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_events" ADD CONSTRAINT "slack_events_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_requests" ADD CONSTRAINT "slack_requests_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_requests" ADD CONSTRAINT "slack_requests_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_requests" ADD CONSTRAINT "slack_requests_slack_thread_id_slack_threads_id_fk" FOREIGN KEY ("slack_thread_id") REFERENCES "public"."slack_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_threads" ADD CONSTRAINT "slack_threads_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_threads" ADD CONSTRAINT "slack_threads_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_threads" ADD CONSTRAINT "slack_threads_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "slack_cards_ref_idx" ON "slack_cards" USING btree ("ref_id");--> statement-breakpoint
CREATE INDEX "slack_requests_owner_idx" ON "slack_requests" USING btree ("owner_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "slack_threads_uq" ON "slack_threads" USING btree ("bot_id","channel_id","thread_ts");--> statement-breakpoint
CREATE INDEX "slack_threads_bot_last_idx" ON "slack_threads" USING btree ("bot_id","last_message_at");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_slack_ts_uq" ON "messages" USING btree ("thread_id","slack_ts") WHERE "messages"."slack_ts" is not null;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_slack_member_id_unique" UNIQUE("slack_member_id");