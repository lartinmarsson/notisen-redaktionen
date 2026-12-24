ALTER TABLE "run_queue" ADD COLUMN "requested_model_id" uuid;
--> statement-breakpoint
ALTER TABLE "run_queue" ADD COLUMN "independent" boolean;
