ALTER TABLE "memory_notes" ADD COLUMN "section_id" uuid;
--> statement-breakpoint
ALTER TABLE "memory_notes" ADD COLUMN "protected" boolean;
--> statement-breakpoint
ALTER TABLE "memory_notes" ADD COLUMN "expires_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "memory_notes" ADD COLUMN "archived_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "memory_notes" ADD COLUMN "trashed_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "memory_notes" ADD COLUMN "reason" text;
--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "smart_memory" boolean;
