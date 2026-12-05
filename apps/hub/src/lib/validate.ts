import type { z } from "zod";
import { AppError } from "./errors.js";

/** Parses request input with a shared zod schema; failures become 400 with a Swedish message. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const detail = result.error.issues
      .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
      .join("; ");
    throw new AppError(400, "validation_error", `Ogiltig förfrågan: ${detail}`);
  }
  return result.data;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads `:name` from the route params; a malformed id is simply "not found". */
export function paramId(params: unknown, what: string, name = "id"): string {
  const value = (params as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== "string" || !UUID.test(value)) throw new AppError(404, "not_found", `${what} hittades inte.`);
  return value;
}
