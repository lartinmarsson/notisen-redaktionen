ALTER TABLE "routines" ADD COLUMN "slack_watch_id" text;
--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "slack_watch_token_enc" text;
--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "slack_watch_last_at" timestamp with time zone;
