ALTER TABLE "messages" ADD COLUMN "steered" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "events_created_id_idx" ON "events" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "messages_thread_created_id_idx" ON "messages" USING btree ("thread_id","created_at","id");--> statement-breakpoint
-- Existing rows: a user message attached to a run it did not start was handed to that run.
UPDATE "messages" AS m SET "steered" = true
  FROM "runs" AS r
  WHERE m."run_id" = r."id" AND m."sender_type" = 'user' AND r."trigger_message_id" IS DISTINCT FROM m."id";
--> statement-breakpoint
UPDATE "runs" SET "updated_at" = coalesce("ended_at", "started_at", "created_at");
--> statement-breakpoint
-- runs.updated_at moves on every UPDATE and is strictly increasing even at millisecond
-- resolution (the API serialises milliseconds), so clients can discard stale copies.
CREATE OR REPLACE FUNCTION runs_bump_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at + interval '1 millisecond');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER runs_updated_at
  BEFORE UPDATE ON runs
  FOR EACH ROW EXECUTE FUNCTION runs_bump_updated_at();
