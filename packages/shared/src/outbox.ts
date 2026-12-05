import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

export const OutboxEmailSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  botId: IdSchema.nullable(),
  runId: IdSchema.nullable(),
  to: z.string(),
  subject: z.string(),
  body: z.string(),
  transport: z.string(),
  createdAt: TimestampSchema,
});
export type OutboxEmail = z.infer<typeof OutboxEmailSchema>;

/** GET /dev/outbox (AUTH_MODE=dev only) — mail "sent" by the logged-in user's bots. */
export const OutboxResponseSchema = z.object({ emails: z.array(OutboxEmailSchema) });
export type OutboxResponse = z.infer<typeof OutboxResponseSchema>;
