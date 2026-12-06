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
