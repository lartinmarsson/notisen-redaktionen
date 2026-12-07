CREATE TABLE "run_transcripts" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"turns" jsonb NOT NULL,
	"message_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tainted" boolean DEFAULT false NOT NULL,
	"seen_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "reasoning_effort" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "timings" jsonb;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "history_anchor_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "run_transcripts" ADD CONSTRAINT "run_transcripts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_transcripts" ADD CONSTRAINT "run_transcripts_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_transcripts" ADD CONSTRAINT "run_transcripts_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_transcripts_thread_idx" ON "run_transcripts" USING btree ("thread_id","created_at");