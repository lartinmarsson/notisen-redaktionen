-- runs by thread (all statuses; the partial runs_one_active_per_thread_uq only covers active runs): a Slack thread's history, group turns since the last person, the gateway's remembered connector tools.
CREATE INDEX IF NOT EXISTS "runs_thread_created_idx" ON "runs" USING btree ("thread_id","created_at");--> statement-breakpoint
-- runs a message started (the timeline's byTrigger lookup, Slack's run for a message).
CREATE INDEX IF NOT EXISTS "runs_trigger_message_idx" ON "runs" USING btree ("trigger_message_id");--> statement-breakpoint
-- open cards: the expiry sweep, closing a thread's cards on a new message, a bot's open cards (brief, scan, transfer).
CREATE INDEX IF NOT EXISTS "approvals_pending_expires_idx" ON "approvals" USING btree ("expires_at") WHERE "approvals"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approvals_pending_thread_idx" ON "approvals" USING btree ("thread_id") WHERE "approvals"."status" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approvals_pending_bot_idx" ON "approvals" USING btree ("bot_id") WHERE "approvals"."status" = 'pending';--> statement-breakpoint
-- an exchange's messages (the exchange view).
CREATE INDEX IF NOT EXISTS "messages_exchange_idx" ON "messages" USING btree ("exchange_id") WHERE "messages"."exchange_id" is not null;--> statement-breakpoint
-- the Slack thread behind a hub thread (gateway, Slack cards, read marks).
CREATE INDEX IF NOT EXISTS "slack_threads_thread_idx" ON "slack_threads" USING btree ("thread_id");--> statement-breakpoint
-- screenshot retention (pruneScreenshots).
CREATE INDEX IF NOT EXISTS "browser_screenshots_created_idx" ON "browser_screenshots" USING btree ("created_at");
