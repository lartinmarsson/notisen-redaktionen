ALTER TABLE "bots" ADD COLUMN "light_model_id" uuid;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "heavy_model_id" uuid;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "light_fallback_model_id" uuid;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "standard_fallback_model_id" uuid;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "heavy_fallback_model_id" uuid;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "locked_tier" text;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "locked_model_id" uuid;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "self_check" text DEFAULT 'scheduled' NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "requested_tier" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "requested_model_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "tier" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "tier_reason" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "tier_note" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "fallback_from_model_name" text;--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_light_model_id_models_id_fk" FOREIGN KEY ("light_model_id") REFERENCES "public"."models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_heavy_model_id_models_id_fk" FOREIGN KEY ("heavy_model_id") REFERENCES "public"."models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_light_fallback_model_id_models_id_fk" FOREIGN KEY ("light_fallback_model_id") REFERENCES "public"."models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_standard_fallback_model_id_models_id_fk" FOREIGN KEY ("standard_fallback_model_id") REFERENCES "public"."models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_heavy_fallback_model_id_models_id_fk" FOREIGN KEY ("heavy_fallback_model_id") REFERENCES "public"."models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_locked_model_id_models_id_fk" FOREIGN KEY ("locked_model_id") REFERENCES "public"."models"("id") ON DELETE set null ON UPDATE no action;