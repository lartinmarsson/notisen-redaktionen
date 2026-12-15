import { sleep } from "../lib/time.js";
import { isContextLengthError, isTransientProviderError, ProviderError } from "../providers/types.js";
import type { ResolvedModel } from "./tiers.js";

/**
 * One model call with the hub's retries (B-07), shared by the main loop and the research parts. While nothing
 * visible has been shown: a transient failure (unreachable, 5xx, cut stream, error in the stream) is tried once
 * more, a 429 up to RATE_LIMIT_RETRIES times with growing waits (the provider's Retry-After when it gives one,
 * capped), then the fallback model takes over. A request too long for the model is compacted in full and
 * tried once more.
 */

export const RATE_LIMIT_RETRIES = 3;
/** The longest wait between two tries, whatever Retry-After says. */
export const MAX_RETRY_WAIT_MS = 30_000;

export interface RetryOptions<T> {
  model: ResolvedModel;
  call: (model: ResolvedModel) => Promise<T>;
  /** Something the user can see has been shown (streamed text): no new try. */
  visible: () => boolean;
  signal: AbortSignal;
  /** The wait before a retry (config.providerRetryDelayMs); doubled for each 429. */
  baseDelayMs: number;
  /** The next model, tried immediately on a confirmed overload or after normal retries (null: none). */
  fallback: (err: ProviderError, failed: ResolvedModel) => Promise<ResolvedModel | null>;
  /** Cuts the request in full; true when something was cut. */
  compact?: () => boolean;
}

export function retryWaitMs(err: ProviderError, attempt: number, baseDelayMs: number): number {
  if (err.status !== 429) return baseDelayMs;
  return Math.min(err.retryAfterMs ?? baseDelayMs * 2 ** (attempt - 1), MAX_RETRY_WAIT_MS);
}

export async function callWithRetry<T>(o: RetryOptions<T>): Promise<{ value: T; model: ResolvedModel }> {
  let model = o.model;
  const tried = new Set([model.model.id]);
  let retries = 0;
  let checkedFallback = false;
  let compacted = false;
  for (;;) {
    try {
      return { value: await o.call(model), model };
    } catch (err) {
      if (o.signal.aborted || !(err instanceof ProviderError) || o.visible()) throw err;
      if (isContextLengthError(err) && o.compact && !compacted) {
        compacted = true;
        if (o.compact()) continue;
        throw err;
      }
      if (!isTransientProviderError(err)) throw err;
      // The proxy has already exhausted the upstream pool. Keep the usual retry when no reserve is available.
      const overloaded = err.status === 503 && /auth_unavailable|no auth available|server_is_overloaded|\boverloaded\b/i.test(err.message);
      const canRetry = retries < (err.status === 429 ? RATE_LIMIT_RETRIES : 1);
      if (!checkedFallback && (overloaded || !canRetry)) {
        checkedFallback = true;
        const fb = await o.fallback(err, model);
        o.signal.throwIfAborted();
        if (fb && !tried.has(fb.model.id)) {
          tried.add(fb.model.id);
          model = fb;
          retries = 0;
          checkedFallback = false;
          continue;
        }
      }
      if (!canRetry) throw err;
      await sleep(retryWaitMs(err, ++retries, o.baseDelayMs), o.signal).catch(() => undefined);
      o.signal.throwIfAborted();
    }
  }
}
