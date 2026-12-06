import type { Page, TestInfo } from "@playwright/test";

/**
 * Records, with times, the app's requests to the hub that match `url` (with a short summary of
 * each answer) and every realtime event the page receives, so that a sporadic failure shows in
 * which order the app got its data. Only for diagnosis: it changes nothing in the test.
 */
export function recordTraffic(
  page: Page,
  url: RegExp,
  summarize: (path: string, body: unknown) => string,
  summarizeEvent: (event: { type: string } & Record<string, unknown>) => string | null,
): string[] {
  const lines: string[] = [];
  const t0 = Date.now();
  const at = () => `+${String(Date.now() - t0).padStart(6)} ms`;
  const pathOf = (u: string) => new URL(u).pathname + new URL(u).search;
  page.on("request", (r) => {
    if (url.test(r.url())) lines.push(`${at()} → ${r.method()} ${pathOf(r.url())}`);
  });
  page.on("requestfinished", async (r) => {
    if (!url.test(r.url())) return;
    const res = await r.response();
    let summary = "";
    try {
      summary = summarize(pathOf(r.url()), JSON.parse((await res?.text()) ?? "null"));
    } catch {
      summary = "(no body)";
    }
    lines.push(`${at()} ← ${res?.status() ?? "?"} ${r.method()} ${pathOf(r.url())} ${summary}`);
  });
  page.on("websocket", (ws) => {
    lines.push(`${at()} ws open`);
    ws.on("framereceived", (f) => {
      if (typeof f.payload !== "string") return;
      try {
        const event = JSON.parse(f.payload) as { type: string } & Record<string, unknown>;
        const extra = summarizeEvent(event);
        if (extra !== null) lines.push(`${at()} ws ${event.type} ${extra}`);
      } catch {
        // not JSON
      }
    });
    ws.on("close", () => lines.push(`${at()} ws closed`));
  });
  return lines;
}

/** Runs `check`; if it fails, attaches the traffic log and `state()` (the hub's own answer) first. */
export async function explainFailure(
  testInfo: TestInfo,
  lines: string[],
  state: () => Promise<string>,
  check: () => Promise<void>,
): Promise<void> {
  try {
    await check();
  } catch (err) {
    let hub = "";
    try {
      hub = await state();
    } catch (e) {
      hub = `could not read: ${String(e)}`;
    }
    await testInfo.attach("diagnosis", { body: `${lines.join("\n")}\n\nThe hub now says:\n${hub}\n`, contentType: "text/plain" });
    console.log(`--- diagnosis (${testInfo.title}) ---\n${lines.join("\n")}\nThe hub now says:\n${hub}\n---`);
    throw err;
  }
}
