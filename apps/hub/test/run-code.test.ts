import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { workspaceRoot } from "../src/gateway/tools/workspace.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { testConfig } from "./support/env.js";

/** run_code (V-06): JavaScript in QuickJS in a worker, with only console.log, files and csv. */
let t: TestHub;
let martin: Client;

beforeAll(async () => {
  const base = testConfig();
  // Small limits so the limit tests are quick (the defaults are 10 s, 64 MB, 100 KB, 256 KB).
  t = await startHub({
    config: { code: { ...base.code, timeoutMs: 1500, memoryBytes: 16 * 1024 * 1024, maxOutputBytes: 300, maxSourceBytes: 2000 } },
  });
  martin = await t.login("Martin");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

const code = (src: string) => ({ toolCalls: [{ name: "run_code", args: { code: src } }] });
const remember = { toolCalls: [{ name: "remember", args: { text: "Momsen är 25 procent", scope: "bot" } }] };

/** Runs one run_code call; returns the tool call row and what the model got back. */
async function runOne(src: string, botOverrides: Record<string, unknown> = {}) {
  const bot = await martin.createBot(t, { selfCheck: "off", ...botOverrides });
  t.script.push(code(src), { text: "Klart." });
  const runId = (await martin.send(bot.id, "Räkna")).runId!;
  const run = await martin.waitForRun(runId, ["completed", "failed", "stopped"], 20_000);
  const detail = (await martin.get(`/runs/${runId}`)).body;
  const result = JSON.stringify(t.script.requests.at(-1)!.at(-1));
  return { run, call: detail.toolCalls[0], result, botId: bot.id };
}

describe("run_code (V-06)", () => {
  it("runs a calculation: logs and the last expression's value come back", async () => {
    const { run, call, result } = await runOne("const xs = [3, 4, 5];\nconsole.log('antal', xs.length);\nxs.reduce((a, b) => a + b * b, 0)");
    expect(run.status).toBe("completed");
    expect(call).toMatchObject({ tool: "run_code", outcome: "ok" });
    expect(result).toContain("Utskrift:\\nantal 3");
    expect(result).toContain("Värde:\\n50");
  });

  it("reads a CSV from the workspace and writes one back (the run is tainted by the read)", async () => {
    const root = workspaceRoot(t.hub.ctx.config.dataDir, martin.user.id);
    await mkdir(path.join(root, "data"), { recursive: true });
    await writeFile(path.join(root, "data", "in.csv"), 'namn,belopp\n"Öst, AB",100\nVäst,250\n');
    const src = [
      "const rows = csv.parse(files.read('data/in.csv'), { header: true });",
      "const out = rows.map((r) => ({ namn: r.namn, moms: Number(r.belopp) * 0.25 }));",
      "files.write('/workspace/data/ut.csv', csv.stringify(out));",
      "files.list('data').map((f) => f.name)",
    ].join("\n");
    const bot = await martin.createBot(t, { selfCheck: "off" });
    // After the read, a memory write asks (outside content), as after read_file.
    t.script.push(code(src), remember);
    const runId = (await martin.send(bot.id, "Räkna moms")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"], 20_000);
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls;
    expect(calls[0].outcome).toBe("ok");
    expect(JSON.stringify(t.script.requests.at(-1)!.at(-1))).toContain("Skrivna filer: /workspace/data/ut.csv");
    expect(await readFile(path.join(root, "data", "ut.csv"), "utf8")).toBe('namn,moms\n"Öst, AB",25\nVäst,62.5\n');
    const card = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals[0];
    expect(card).toMatchObject({ tool: "remember", reason: "external_content" });
    t.script.push({ text: "Ok." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId);
  });

  it("puts a structured result on the tool call: output, value, written files, error and time (owner only)", async () => {
    const ok = await runOne("console.log('hej');\nfiles.write('struktur/ut.txt', 'abc');\n({ summa: 3 })");
    expect(ok.call.code).toEqual({
      output: "hej\n",
      truncated: false,
      value: JSON.stringify({ summa: 3 }, null, 2),
      files: [{ path: "/workspace/struktur/ut.txt", name: "ut.txt", size: 3 }],
      error: null,
      errorLine: null,
      errorKind: null,
      ms: expect.any(Number),
    });
    const failed = await runOne("console.log('före');\nnull.x");
    expect(failed.call.outcome).toBe("error");
    expect(failed.call.code).toMatchObject({ output: "före\n", value: null, files: [], errorLine: 2, errorKind: "error" });
    expect(failed.call.code.error).toMatch(/^Koden gav ett fel på rad 2: .*TypeError/);
    const capped = await runOne("for (let i = 0; i < 200; i++) console.log('rad ' + i);");
    expect(capped.call.code).toMatchObject({ truncated: true, value: null, error: null });
    const slow = await runOne("while (true) {}");
    expect(slow.call.code).toMatchObject({ errorKind: "timeout", errorLine: null, value: null });
    // Never ran: no structured result. Other tools have none either.
    const big = await runOne(`// ${"x".repeat(3000)}\n1`);
    expect(big.call.code).toBeNull();
    // Over realtime too, to the owner.
    const events = await martin.ws();
    await runOne("1 + 1");
    const done = await events.waitFor((e: any) => e.type === "tool_call.finished" && e.toolCall.tool === "run_code");
    expect((done as any).toolCall.code).toMatchObject({ value: "2", error: null });
    events.close();
  });

  it("a script that only computes does not taint the run", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(code("1 + 1"), remember, { text: "Klart." });
    const runId = (await martin.send(bot.id, "Räkna")).runId!;
    expect((await martin.waitForRun(runId, ["completed", "waiting_approval"], 20_000)).status).toBe("completed");
    expect((await martin.get(`/runs/${runId}`)).body.toolCalls.map((c: { outcome: string }) => c.outcome)).toEqual(["ok", "ok"]);
  });

  it("stops at the time limit", async () => {
    const started = Date.now();
    const { call, result } = await runOne("let i = 0;\nwhile (true) { i++; }");
    expect(call).toMatchObject({ outcome: "error", errorCode: "code_timeout" });
    expect(result).toContain("tidsgränsen (1.5 s)");
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it("stops at the memory limit", async () => {
    const { call, result } = await runOne("const a = [];\nfor (;;) a.push('x'.repeat(1000) + a.length);");
    expect(call).toMatchObject({ outcome: "error", errorCode: "code_memory_limit" });
    expect(result).toContain("minnesgränsen (16 MB)");
  });

  it("caps the output and says so", async () => {
    const { call, result } = await runOne("for (let i = 0; i < 200; i++) console.log('rad ' + i);");
    expect(call.outcome).toBe("ok");
    expect(result).toContain("rad 0");
    expect(result).not.toContain("rad 199");
    expect(result).toContain("Utskriften kortades");
  });

  it("has no fetch, require, process, binary buffers or way out of the workspace", async () => {
    const probe = await runOne(
      "[typeof fetch, typeof require, typeof process, typeof import.meta, typeof globalThis.std, typeof globalThis.os, typeof ArrayBuffer, typeof Uint8Array]",
    );
    // import.meta is a syntax error in a script: the whole probe fails at parse.
    expect(probe.call.outcome).toBe("error");
    const { result } = await runOne(
      "[typeof fetch, typeof require, typeof process, typeof globalThis.std, typeof globalThis.os, typeof XMLHttpRequest, typeof ArrayBuffer, typeof Uint8Array]",
    );
    expect(result).toContain(JSON.stringify(JSON.stringify(Array(8).fill("undefined"), null, 2)).slice(1, -1));
    const req = await runOne("\nrequire('fs')");
    expect(req.call).toMatchObject({ outcome: "error", errorCode: "code_failed" });
    expect(req.result).toContain("på rad 2");
    expect(req.result).toContain("ReferenceError");
    const out = await runOne("files.read('../../etc/passwd')");
    expect(out.result).toContain("utanför arbetsytan");
  });

  it("refuses code over the size limit", async () => {
    const { call, result } = await runOne(`// ${"x".repeat(3000)}\n1`);
    expect(call).toMatchObject({ outcome: "error", errorCode: "code_failed" });
    expect(result).toContain("Koden är för lång");
  });

  it("is never run in a scan (the scan lock refuses it)", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(code("1 + 1"), { text: "Inget att föreslå." });
    const res = await martin.post(`/bots/${bot.id}/scan/run`);
    expect(res.status).toBe(202);
    await martin.waitForRun(res.body.runId);
    await t.hub.ctx.engine.idle();
    const [call] = (await martin.get(`/runs/${res.body.runId}`)).body.toolCalls;
    expect(call).toMatchObject({ tool: "run_code", outcome: "refused", errorCode: "scan_read_only" });
    await t.hub.ctx.db.update((await import("../src/db/schema.js")).bots).set({ scanEnabled: false, scanNextAt: null });
  });

  it("the demo model runs 'kör kod: …'", async () => {
    const bot = await martin.createBot(t, { modelId: t.demoModelId, selfCheck: "off" });
    const runId = (await martin.send(bot.id, "kör kod: [1, 2, 3].map((x) => x * 7).join('-')")).runId!;
    await martin.waitForRun(runId, ["completed"], 20_000);
    const msgs = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { senderType: string; text: string }[];
    expect(msgs.filter((m) => m.senderType === "bot").at(-1)!.text).toContain("7-14-21");
  });
});
