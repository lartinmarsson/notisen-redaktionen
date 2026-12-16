ALTER TABLE "routine_runs" ADD COLUMN "background_thread_id" uuid;
--> statement-breakpoint
ALTER TABLE "routine_runs" ADD COLUMN "slack_window_incomplete" boolean;
