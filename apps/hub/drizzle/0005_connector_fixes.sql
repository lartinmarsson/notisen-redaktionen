ALTER TABLE "approvals" ADD COLUMN "tool_title" text;--> statement-breakpoint
ALTER TABLE "connector_tools" ADD COLUMN "reviewed_hash" text;--> statement-breakpoint
ALTER TABLE "connector_tools" ADD COLUMN "reviewed_description" text;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD COLUMN "connector_name" text;--> statement-breakpoint
-- Tools reviewed before this migration: their current text is what was reviewed.
UPDATE "connector_tools" SET "reviewed_hash" = "content_hash", "reviewed_description" = "description" WHERE "reviewed" = true;--> statement-breakpoint
UPDATE "tool_calls" SET "connector_name" = c."name" FROM "connectors" c WHERE c."id" = "tool_calls"."connector_id";--> statement-breakpoint
UPDATE "approvals" SET "tool_title" = t."title" FROM "connector_tools" t WHERE t."model_name" = "approvals"."tool" AND "approvals"."connector_id" IS NOT NULL;
