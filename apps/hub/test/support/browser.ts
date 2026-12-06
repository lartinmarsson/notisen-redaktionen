import type { Config } from "../../src/config.js";
import type { ChatMessage } from "../../src/providers/types.js";
import type { FakeSite } from "./fake-site.js";
import { testConfig } from "./env.js";
import { type Client, startHub, type StartOptions, type TestHub } from "./harness.js";

/** A hub whose browser may reach the fake site (test mode) and nothing else on loopback. */
export async function startBrowserHub(site: FakeSite, opts: StartOptions & { browser?: Partial<Config["browser"]> } = {}): Promise<TestHub> {
  const base = testConfig(opts.config);
  return startHub({
    ...opts,
    config: {
      ...opts.config,
      dataDir: opts.config?.dataDir ?? base.dataDir,
      browser: { ...base.browser, staleCheckMs: 200, testAllowOrigins: [site.origin, site.altOrigin], ...opts.browser },
    },
  });
}

export async function browserBot(t: TestHub, client: Client, overrides: Record<string, unknown> = {}) {
  const bot = await client.createBot(t, overrides);
  const res = await client.patch(`/bots/${bot.id}`, { browserEnabled: true });
  if (res.status !== 200) throw new Error(`enable browser failed: ${JSON.stringify(res.body)}`);
  return res.body.bot as typeof bot;
}

/** The text of the latest tool result the model was given. */
export function lastTool(messages: ChatMessage[]): string {
  const m = [...messages].reverse().find((x) => x.role === "tool");
  return m && m.role === "tool" ? m.content : "";
}

/** The ref of an element in the latest browser_read result, by role and name. */
export function refOf(messages: ChatMessage[], role: string, name: string): string {
  const read = [...messages].reverse().find((x) => x.role === "tool" && x.content.includes("[ref="));
  const text = read && read.role === "tool" ? read.content : "";
  const m = new RegExp(`- ${role} "${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^\\n]*?\\[ref=([a-z0-9]+)\\]`).exec(text);
  if (!m) throw new Error(`no ${role} "${name}" in:\n${text}`);
  return m[1]!;
}

export async function waitUntil<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 8000, label = "condition"): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}
