/** The time the scheduler and webhook checks go by; tests substitute a controlled clock. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
