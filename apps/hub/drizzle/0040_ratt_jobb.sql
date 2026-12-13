ALTER TABLE "webhooks" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "board_triggers" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "signature_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_events_signature_uq" ON "webhook_events" USING btree ("webhook_id","signature_hash");
