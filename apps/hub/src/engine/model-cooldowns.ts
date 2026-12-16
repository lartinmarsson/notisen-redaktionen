import { isCliProxy } from "@redaktionen/shared";
import type { ProviderError } from "../providers/types.js";
import type { ResolvedModel } from "./tiers.js";

type Pause = { connection: string; until: number };

// One hub process. A change to the credentials, URL or model name must not
// transfer a pause to a different account. Never retain keys or error payloads.
const connection = (m: ResolvedModel) => JSON.stringify([m.providerRow.id, m.providerRow.updatedAt.getTime(), m.model.name]);
export class ModelCooldowns {
  private readonly pauses = new Map<string, Pause>();

  constructor(private readonly now: () => number = Date.now) {}

  record(m: ResolvedModel, error: ProviderError): boolean {
    const ms = error.retryAfterMs;
    if (error.status !== 429 || !error.modelCooldown || !ms || !Number.isFinite(ms) || ms < 1 ||
        m.providerRow.kind !== "openai-compatible" || !isCliProxy(m.providerRow.name)) return false;
    const id = m.model.id;
    const prev = this.current(m);
    // Bound a bad Retry-After even when the provider never corrects it.
    const until = Math.max(prev?.until ?? 0, this.now() + Math.min(ms, 7 * 86400_000));
    this.pauses.delete(id);
    if (this.pauses.size >= 512) this.pauses.delete(this.pauses.keys().next().value!);
    this.pauses.set(id, { connection: connection(m), until });
    return true;
  }

  current(m: ResolvedModel): Pause | undefined {
    const entry = this.pauses.get(m.model.id);
    if (!entry) return;
    if (entry.until <= this.now()) this.pauses.delete(m.model.id);
    else if (entry.connection === connection(m)) return entry;
  }

  /** A locked run can still prove recovery. Ignore success from an older in-flight request. */
  recovered(m: ResolvedModel, previous: Pause | undefined): void {
    if (previous && previous === this.pauses.get(m.model.id)) this.pauses.delete(m.model.id);
  }

  status() {
    const now = this.now();
    const rows: { modelId: string; until: string }[] = [];
    for (const [modelId, pause] of this.pauses) {
      if (pause.until <= now) this.pauses.delete(modelId);
      else rows.push({ modelId, until: new Date(pause.until).toISOString() });
    }
    return rows;
  }
}
