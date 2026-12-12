ALTER TABLE "approvals" ADD COLUMN "connector_internal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_connectors" ADD COLUMN "write_rule" text DEFAULT 'ask' NOT NULL;