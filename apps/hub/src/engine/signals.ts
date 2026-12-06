/** owner_deactivated (M7): an admin deactivated the bot's owner. transferred (M8): an admin moved the bot to a new owner. */
export type StopKind = "user" | "emergency" | "budget" | "paused" | "deleted" | "shutdown" | "proactive_budget" | "owner_deactivated" | "transferred";

/** Abort reason for a run's AbortController, or thrown by the loop itself. */
export class StopSignal extends Error {
  constructor(readonly kind: StopKind) {
    super(`Run stopped (${kind})`);
    this.name = "StopSignal";
  }
}

/** A run failure with a Swedish, user-facing message. */
export class RunFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunFailure";
  }
}
