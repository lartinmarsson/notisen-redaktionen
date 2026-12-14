-- Old failures stored the whole failed query with its parameters (the conversation, file bytes and all) as the
-- error text. Keep that it failed and what came before, drop the rest. New failures are short from the start (lib/errors.ts).
UPDATE "messages" SET "text" = left("text", strpos("text", 'Failed query:') - 1) || 'databasen tog inte emot en ändring.' WHERE "sender_type" = 'system' AND "text" LIKE '%Ett oväntat fel inträffade i hubben: Failed query:%';--> statement-breakpoint
UPDATE "runs" SET "error" = left("error", strpos("error", 'Failed query:') - 1) || 'databasen tog inte emot en ändring.' WHERE "error" LIKE '%Ett oväntat fel inträffade i hubben: Failed query:%';--> statement-breakpoint
UPDATE "bots" SET "error_message" = left("error_message", strpos("error_message", 'Failed query:') - 1) || 'databasen tog inte emot en ändring.' WHERE "error_message" LIKE '%Ett oväntat fel inträffade i hubben: Failed query:%';--> statement-breakpoint
UPDATE "notifications" SET "body" = left("body", strpos("body", 'Failed query:') - 1) || 'databasen tog inte emot en ändring.' WHERE "body" LIKE '%Ett oväntat fel inträffade i hubben: Failed query:%';
