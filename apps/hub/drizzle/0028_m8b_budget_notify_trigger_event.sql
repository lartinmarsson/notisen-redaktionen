ALTER TABLE "bots" ADD COLUMN "budget_notified_on" text;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "budget_warned_on" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "connector_trigger_event_id" uuid;