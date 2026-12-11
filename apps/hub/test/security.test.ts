import http from "node:http";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fetchReadable } from "../src/gateway/tools/web-fetch.js";
import { resolveInWorkspace, workspaceRoot } from "../src/gateway/tools/workspace.js";
import { ToolRefusal } from "../src/gateway/types.js";
import { isPublicAddress } from "../src/lib/ssrf.js";
import type { ChatMessage } from "../src/providers/types.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const toolResults = (msgs: ChatMessage[]) => msgs.filter((m) => m.role === "tool").map((m) => m.content);

describe("workspace path traversal", () => {
  let root: string;
  beforeAll(async () => {
    const base = await mkdtemp(path.join(tmpdir(), "ws-"));
    root = path.join(base, "root");
    await mkdir(root);
    await writeFile(path.join(base, "secret.txt"), "hemligt");
    await symlink(base, path.join(root, "ut"));
  });

  it.each([
    "../secret.txt",
    "../../etc/passwd",
    "a/../../secret.txt",
    "/etc/passwd",
    "/workspace/../secret.txt",
    "C:/Windows/system.ini",
    "..\\secret.txt",
    "ut/secret.txt",
    "fil\0.txt",
  ])("refuses %j", async (p) => {
    await expect(resolveInWorkspace(root, p)).rejects.toBeInstanceOf(ToolRefusal);
  });

  it.each([
    ["anteckning.txt", "anteckning.txt"],
    ["/workspace/mapp/fil.txt", "mapp/fil.txt"],
    ["mapp/../fil.txt", "fil.txt"],
  ])("accepts %j", async (p, rel) => {
    expect(await resolveInWorkspace(root, p)).toBe(path.join(root, rel));
  });
});

describe("SSRF guard", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe",
  ])("blocks %s", (ip) => {
    expect(isPublicAddress(ip, { allowLoopback: false })).toBe(false);
  });
  it("allows public addresses, and loopback only with the test flag", () => {
    expect(isPublicAddress("93.184.216.34", { allowLoopback: false })).toBe(true);
    expect(isPublicAddress("2606:4700::1111", { allowLoopback: false })).toBe(true);
    expect(isPublicAddress("127.0.0.1", { allowLoopback: true })).toBe(true);
    expect(isPublicAddress("10.0.0.1", { allowLoopback: true })).toBe(false);
  });

  const strict = { allowLoopback: false };
  const signal = () => new AbortController().signal;
  it.each([
    "http://127.0.0.1/",
    "http://localhost:4000/health",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://2130706433/", // 127.0.0.1 as a decimal
    "http://0x7f000001/",
    "http://[::ffff:127.0.0.1]/",
  ])("web_fetch refuses %s", async (url) => {
    await expect(fetchReadable(url, strict, signal())).rejects.toBeInstanceOf(ToolRefusal);
  });
  it.each(["file:///etc/passwd", "ftp://example.com/", "gopher://x/", "data:text/plain,hej"])("refuses scheme %s", async (url) => {
    await expect(fetchReadable(url, strict, signal())).rejects.toThrow(/Bara http- och https-adresser/);
  });
});

describe("web_fetch end to end", () => {
  let site: http.Server;
  let siteUrl: string;
  let t: TestHub;
  let strictHub: TestHub;
  let martin: Client;

  beforeAll(async () => {
    site = http.createServer((req, res) => {
      if (req.url === "/redirect-internal") {
        res.writeHead(302, { location: "http://169.254.169.254/latest" }).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><head><title>Testsida</title><style>.x{}</style></head><body><h1>Rubrik</h1><p>Brödtext &amp; mer.</p><script>alert(1)</script></body></html>");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    t = await startHub(); // WEB_FETCH_ALLOW_LOOPBACK=true in tests
    martin = await t.login("Martin");
  });
  afterAll(async () => {
    site.close();
    await t.close();
    await strictHub?.close();
  });
  beforeEach(() => t.script.reset());

  it("fetches readable text (loopback allowed by the test flag)", async () => {
    const bot = await martin.createBot(t);
    t.script.push({ toolCalls: [{ name: "web_fetch", args: { url: `${siteUrl}/` } }] }, { text: "Ok." });
    const run = await martin.waitForRun((await martin.send(bot.id, "hämta")).runId!);
    expect(run.status).toBe("completed");
    const out = toolResults(t.script.requests[1]!)[0]!;
    expect(out).toContain("Titel: Testsida");
    expect(out).toContain("# Rubrik\n\nBrödtext & mer.");
    expect(out).not.toContain("alert(1)");
    expect((await martin.get(`/runs/${run.id}`)).body.run.statusLine).toBeNull();
  });

  it("refuses redirects to internal addresses", async () => {
    const bot = await martin.createBot(t);
    t.script.push({ toolCalls: [{ name: "web_fetch", args: { url: `${siteUrl}/redirect-internal` } }] }, { text: "Ok." });
    const run = await martin.waitForRun((await martin.send(bot.id, "hämta")).runId!);
    expect((await martin.get(`/runs/${run.id}`)).body.toolCalls[0].outcome).toBe("refused");
    expect(toolResults(t.script.requests[1]!)[0]).toMatch(/internt eller privat nät/);
  });

  it("without the flag, loopback is refused through the gateway", async () => {
    strictHub = await startHub({ config: { webFetchAllowLoopback: false } });
    const c = await strictHub.login("Martin");
    const bot = await c.createBot(strictHub);
    strictHub.script.push({ toolCalls: [{ name: "web_fetch", args: { url: `${siteUrl}/` } }] }, { text: "Ok." });
    const run = await c.waitForRun((await c.send(bot.id, "hämta")).runId!);
    expect((await c.get(`/runs/${run.id}`)).body.toolCalls[0].outcome).toBe("refused");
  });

  it("workspace tools stay inside the user's workspace end to end", async () => {
    const bot = await martin.createBot(t);
    t.script.push(
      {
        toolCalls: [
          { name: "write_file", args: { path: "../../utanför.txt", content: "x" } },
          { name: "read_file", args: { path: "/etc/passwd" } },
          { name: "write_file", args: { path: "notes/idé.txt", content: "Hej" } },
          { name: "read_file", args: { path: "/workspace/notes/idé.txt" } },
        ],
      },
      { text: "Ok." },
    );
    const run = await martin.waitForRun((await martin.send(bot.id, "filer")).runId!);
    const outcomes = (await martin.get(`/runs/${run.id}`)).body.toolCalls.map((c: { outcome: string }) => c.outcome);
    expect(outcomes).toEqual(["refused", "refused", "ok", "ok"]);
    const results = toolResults(t.script.requests[1]!);
    expect(results[0]).toContain("utanför arbetsytan");
    expect(results[3]).toContain("Hej");
    // Shared by the user's bots: another bot of Martin's sees the file.
    const other = await martin.createBot(t);
    t.script.push({ toolCalls: [{ name: "list_files", args: { path: "notes" } }] }, { text: "Ok." });
    await martin.waitForRun((await martin.send(other.id, "lista")).runId!);
    expect(toolResults(t.script.requests.at(-1)!)[0]).toContain("idé.txt");
    expect(workspaceRoot(t.hub.ctx.config.dataDir, martin.user.id)).toContain(martin.user.id);
  });
});
