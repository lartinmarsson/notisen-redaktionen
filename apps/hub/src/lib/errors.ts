import type { ErrorCode } from "@redaktionen/shared";

/** An error with an HTTP status and a Swedish, user-facing message. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ErrorCode,
    message: string,
    /** Field-level validation errors (JSON pointer + Swedish message), sent as `error.fields`. */
    readonly fields?: { path: string; message: string }[],
    /** M8 step A: `bot_name_taken` only: sent as `error.nameConflicts`. */
    readonly nameConflicts?: { botId: string; name: string; suggestedName: string }[],
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what = "Resursen") => new AppError(404, "not_found", `${what} hittades inte.`);
export const forbidden = (message = "Du har inte behörighet att göra det här.") =>
  new AppError(403, "forbidden", message);
export const badRequest = (message: string) => new AppError(400, "bad_request", message);
export const conflict = (message: string) => new AppError(409, "conflict", message);

/**
 * An unexpected error's text for the owner: short, and never a failed query with its parameters (they hold the
 * conversation; the full error is in the hub's log).
 */
export function unexpectedErrorText(err: unknown): string {
  const e = err as { message?: unknown; cause?: { message?: unknown } } | null;
  const raw = typeof e?.message === "string" ? e.message : String(err);
  const cause = typeof e?.cause?.message === "string" ? e.cause.message : null;
  const text = raw.startsWith("Failed query:") ? `databasen tog inte emot en ändring${cause ? ` (${cause})` : ""}` : raw;
  const clean = text.replaceAll("\u0000", "").trim();
  return clean.length > 300 ? `${clean.slice(0, 300)} …` : clean;
}
