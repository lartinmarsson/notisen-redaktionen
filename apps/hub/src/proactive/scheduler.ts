import type { AppContext } from "../context.js";

/**
 * Milestone 4 step B's timed work, run from the routine scheduler's timer: due scans, due morning
 * briefs, snoozed suggestions coming back, and notifications held outside working hours.
 */
export class ProactiveScheduler {
  private ticking: Promise<void> | null = null;
  private closing = false;

  constructor(private readonly app: AppContext) {}

  /** On boot, before runs are recovered: scan threads stay hidden from the DM. */
  async init(): Promise<void> {
    await this.app.scans.registerHidden();
    await this.app.reflections.registerHidden();
  }

  /** One pass; overlapping calls share the running one. */
  tick(): Promise<void> {
    if (this.closing) return Promise.resolve();
    this.ticking ??= this.pass().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    await this.ticking?.catch(() => undefined);
  }

  private async pass(): Promise<void> {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ["scans", () => this.app.scans.tick()],
      ["briefs", () => this.app.briefs.tick()],
      ["reflections", () => this.app.reflections.tick()],
      // M7 step C: connector triggers due for a poll (R-08).
      ["connector_triggers", () => this.app.connectorTriggers.tick()],
      ["improvements", () => this.app.improvements.wake()],
      ["suggestions", () => this.app.suggestions.wake()],
      ["notifications", () => this.app.notifications.release()],
      // M9 step C (G-09): once a day, log rows older than ACTIVITY_RETENTION_MONTHS go.
      ["retention", () => this.app.retention.tick()],
      // Speed: replayed run transcripts are kept TRANSCRIPT_RETENTION_HOURS.
      ["transcripts", () => this.app.retention.pruneTranscripts()],
      // Slack's dedup keys are kept a week.
      ["slack_events", () => this.app.retention.pruneSlackEvents()],
      // Browser screenshots are kept BROWSER_SCREENSHOT_RETENTION_DAYS (not those a parked run or open card uses).
      ["screenshots", () => this.app.retention.pruneScreenshots()],
      // M1: due memory extractions; started, not awaited (a model call must not hold up the other steps).
      [
        "auto_memory",
        async () => {
          void this.app.autoMemory.tick().catch((err) => console.error("proactive auto_memory tick failed", err));
        },
      ],
    ];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (err) {
        console.error(`proactive ${name} tick failed`, err);
      }
    }
  }
}
