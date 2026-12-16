ALTER TABLE "board_posts" ADD COLUMN "case_key" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "board_posts_active_case_uq" ON "board_posts" ("author_user_id", "case_key")
  WHERE "kind" = 'task' AND "case_key" IS NOT NULL AND "status" <> 'done';
