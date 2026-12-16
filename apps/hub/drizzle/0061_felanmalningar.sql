ALTER TABLE "messages" ADD COLUMN "report_decision" jsonb;
--> statement-breakpoint
ALTER TABLE "routines" ADD COLUMN "report_mandate" jsonb;
--> statement-breakpoint
CREATE TABLE "report_cases" (
 "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
 "owner_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
 "bot_id" uuid NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE,
 "routine_id" uuid NOT NULL REFERENCES "routines"("id") ON DELETE CASCADE,
 "run_id" uuid REFERENCES "runs"("id") ON DELETE SET NULL,
 "message_id" uuid REFERENCES "messages"("id") ON DELETE SET NULL,
 "source_key" text NOT NULL,
 "report_id" uuid,
 "article_id" uuid,
 "phase" text NOT NULL,
 "payload" jsonb NOT NULL,
 "created_at" timestamp with time zone DEFAULT now() NOT NULL,
 "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "report_cases_source" ON "report_cases" ("owner_id", "source_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "report_cases_report" ON "report_cases" ("owner_id", "report_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "report_cases_message" ON "report_cases" ("message_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "report_cases_writer" ON "report_cases" ("owner_id", "article_id") WHERE "phase" = 'applying';
