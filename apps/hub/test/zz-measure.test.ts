import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, it } from "vitest";
import { type Client, startHub, type TestHub } from "./support/harness.js";

let t: TestHub;
let martin: Client;
beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
});
afterAll(() => t.close());

it("measures", async () => {
  const fredrik = await t.login("Fredrik");
  const kristoffer = await t.login("Kristoffer");
  const a = await martin.createBot(t, { name: "Nyhetsboten", label: "Nyheter", area: "Bevakar nyheter och skriver notiser", selfCheck: "off" });
  await martin.createBot(t, { name: "Ekonomiboten", label: "Ekonomi", area: "Fakturor och bokföring" });
  await fredrik.createBot(t, { name: "Sportboten", label: "Sport", area: "Sportbevakning" });
  await kristoffer.createBot(t, { name: "Webbboten", label: "Webb", area: "Sajten och SEO" });
  const out: Record<string, unknown> = {};
  for (const browser of [false, true]) {
    await martin.patch(`/bots/${a.id}`, { browserEnabled: browser });
    t.script.reset();
    t.script.push({ text: "Hej." });
    await martin.waitForRun((await martin.send(a.id, "Hej")).runId!);
    const sys = t.script.requests[0]![0]!.content as string;
    const tools = t.script.offeredSpecs[0]!;
    out[browser ? "on" : "off"] = {
      system: sys.length,
      tools: JSON.stringify(tools).length,
      total: sys.length + JSON.stringify(tools).length,
      toolCount: tools.length,
      names: tools.map((x) => `${x.name}:${JSON.stringify(x).length}`),
      specs: tools,
    };
    if (!browser) writeFileSync(process.env.MEASURE_OUT! + ".sys.txt", sys);
  }
  writeFileSync(process.env.MEASURE_OUT!, JSON.stringify(out, null, 2));
});
