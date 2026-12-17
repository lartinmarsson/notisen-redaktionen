import { expect, it } from "vitest";
import { ModelCooldowns } from "../src/engine/model-cooldowns.js";
import { callWithRetry } from "../src/engine/model-retry.js";
import type { ResolvedModel } from "../src/engine/tiers.js";
import { ProviderError } from "../src/providers/types.js";

it("defers a verified social review while both proxy models cool down, then uses the first available model", async () => {
  const model = (id: string) => ({
    model: { id, name: id },
    providerRow: { id: "proxy", name: "CLIProxy", kind: "openai-compatible", updatedAt: new Date(0) },
  } as ResolvedModel);
  const primary = model("primary"), reserve = model("reserve");
  let now = Date.now();
  const cooldowns = new ModelCooldowns(() => now);
  const calls: string[] = [];
  let busy = true;
  const run = (deferCooldown = true) => callWithRetry({
    model: primary, cooldowns, deferCooldown,
    signal: new AbortController().signal, visible: () => false, baseDelayMs: 1,
    fallback: async (_, failed) => failed === primary && !cooldowns.current(reserve) ? reserve : null,
    call: async m => {
      calls.push(m.model.id);
      if (busy) throw new ProviderError("http", "HTTP 429", "", 429, m === primary ? 86400_000 : 300_000, true);
      return "ok";
    },
  });
  await expect(run()).rejects.toMatchObject({ status: 429, modelCooldown: true });
  expect(calls).toEqual(["primary", "reserve"]);
  await expect(run()).rejects.toMatchObject({ status: 429, modelCooldown: true });
  expect(calls).toEqual(["primary", "reserve"]);
  now += 300_000;
  busy = false;
  expect((await run()).model).toBe(reserve);
  expect(calls).toEqual(["primary", "reserve", "reserve"]);
  // Interactive runs may still prove recovery if a reserve is unavailable.
  cooldowns.record(reserve, new ProviderError("http", "HTTP 429", "", 429, 300_000, true));
  expect((await run(false)).model).toBe(primary);
  expect(cooldowns.current(primary)).toBeUndefined();
});
