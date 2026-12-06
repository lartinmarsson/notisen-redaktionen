ALTER TABLE "approvals" ADD COLUMN "closed_by_message" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "prompt_caching" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "cached_input_price_per_mtok" numeric(14, 6);