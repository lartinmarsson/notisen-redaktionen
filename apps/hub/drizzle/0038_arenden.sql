CREATE SEQUENCE IF NOT EXISTS "board_task_number_seq";--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "task_number" integer;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "priority" text;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "deadline" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "affects" text;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "expected" text;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "verifier_bot_id" uuid;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "verifier_bot_name" text;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "verifier_user_id" uuid;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "evidence" text;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "reopen_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "board_posts" ADD COLUMN "task_chain" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "board_comments" ADD COLUMN "kind" text DEFAULT 'comment' NOT NULL;--> statement-breakpoint
ALTER TABLE "board_posts" ADD CONSTRAINT "board_posts_verifier_bot_id_bots_id_fk" FOREIGN KEY ("verifier_bot_id") REFERENCES "public"."bots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_posts" ADD CONSTRAINT "board_posts_verifier_user_id_users_id_fk" FOREIGN KEY ("verifier_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "board_posts_task_number_uq" ON "board_posts" USING btree ("task_number");
