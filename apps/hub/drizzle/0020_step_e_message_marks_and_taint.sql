ALTER TABLE "messages" ADD COLUMN "important" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "system_kind" text;--> statement-breakpoint
ALTER TABLE "reflections" ADD COLUMN "material_tainted" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "tainted" boolean;