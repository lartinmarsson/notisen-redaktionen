import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { locateReport } from "../src/automation/reports.js";

const stamp = "2026-12-16T18:24:30.654Z";
const site = { id: randomUUID(), name: "ÅbyNytt", domain: "aby.test" };
const event = {
  ts: (Date.parse(stamp) / 1000).toFixed(6), link: "https://example.test/1",
  text: "Anmälan\n/lokalt/bibliotek-456\nÅbyNytt | " + stamp + " | läsare",
};
const record = (time = stamp, name = site.name) => ({
  id: randomUUID(), status: "pending", site: { ...site, name }, createdAt: time,
  articleUrl: "/lokalt/bibliotek-456", description: "Kontrollera öppettiden.",
});
const target = record();
const older = record("2026-12-16T18:24:29.654Z");

describe("Match one unique HUB report to the Slack event", () => {
  it("uses site, path and timestamp together", async () => {
    const other = record(stamp, "AndraNytt");
    const read = async () => ({ reports: [other], total: 1 });
    expect(await locateReport(event, 0, read)).toBeNull();
    expect(await locateReport(event, 0, async () => ({ reports: [other, target], total: 2 }))).toEqual(target);
    expect(await locateReport({ ...event, text: event.text.replace("456", "457") }, 0, read)).toBeNull();
    expect(await locateReport({ ...event, text: event.text.replace("ÅbyNytt", "") }, 0, read)).toBeNull();
  });
  it("stops when the last timestamp is strictly older than the match", async () => {
    const read = vi.fn(async () => ({ reports: [target, older], total: 550 }));
    expect(await locateReport(event, 0, read)).toEqual(target);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each([
    { reports: [record()], total: 2 },
    { reports: [target], total: 2 },
    { reports: [], total: 2 },
    { reports: [older], total: 3 },
    { reports: [record("2026-12-16T18:24:31.654Z")], total: 2 },
  ])("rejects ambiguous or unstable pagination %#", async page => {
    const read = vi.fn(async (_tool, args) => args.offset ? page : { reports: [target], total: 2 });
    expect(await locateReport(event, 0, read)).toBeNull();
    expect(read).toHaveBeenLastCalledWith("hub__error_reports", { status: "all", limit: 8, offset: 1 });
  });
  it("resolves ties across pages without matching a different site", async () => {
    const read = async (_name: string, args: Record<string, unknown>) => ({
      reports: [args.offset ? target : record(stamp, "AndraNytt")], total: 2,
    });
    expect(await locateReport(event, 0, read)).toEqual(target);
  });
});
