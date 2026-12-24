import { expect, it, vi } from "vitest";
import { NewsFollowups } from "../src/gateway/news-followups.js";
import { followupReasons } from "../src/gateway/news-reasons.js";

const watch = { ownerId: "owner", botId: "watch", newsEditorId: "editor", newsScoped: true, humanSourceMessageId: null };
const editor = { ownerId: "owner", botId: "editor", newsScoped: true, humanSourceMessageId: null,
  exchange: { exchangeId: "exchange", kind: "handoff" as const, askerBotId: "watch", askerBotName: "Watch",
    askerOwnerId: "owner", askerOwnerName: "Owner", chain: ["watch"], crossOwner: false } };
const ref = { ownerId: "owner", site: "riks", article: "123", action: "inspect", linkHash: "hash" } as const;

it("only warns the same watch on a verified read of the exact article for that editor", () => {
  const hints = new NewsFollowups();
  hints.refused(editor, "cms", "123", followupReasons.prior);
  expect(hints.onReceipt(watch, "cms", ref)).toContain("publiceringskvitto");
  for (const change of [{ botId: "other" }, { newsEditorId: "other" }, { ownerId: "other" },
    { newsScoped: false }, { collect: true }, { humanSourceMessageId: "human" }, { exchange: editor.exchange }]) {
    expect(hints.onReceipt({ ...watch, ...change }, "cms", ref)).toBeUndefined();
  }
  for (const change of [{ article: "124" }, { site: "hub" as const }, { ownerId: "other" }, { linkHash: "" }]) {
    expect(hints.onReceipt(watch, "cms", { ...ref, ...change })).toBeUndefined();
  }
  expect(hints.onReceipt(watch, "other", ref)).toBeUndefined();
  expect(new NewsFollowups().onReceipt(watch, "cms", ref)).toBeUndefined();
});

it("ignores unrelated failures and other owners", () => {
  const hints = new NewsFollowups();
  hints.refused(editor, "cms", "123", followupReasons.mismatch);
  hints.refused({ ...editor, exchange: { ...editor.exchange, crossOwner: true } }, "cms", "123", followupReasons.prior);
  hints.refused({ ...editor, exchange: { ...editor.exchange, askerOwnerId: "other" } }, "cms", "123", followupReasons.prior);
  expect(hints.onReceipt(watch, "cms", ref)).toBeUndefined();
});

it.each(["update", "publish"] as const)("clears the hint on successful %s by the same editor", action => {
  const hints = new NewsFollowups();
  hints.refused(editor, "cms", "123", followupReasons.prior);
  hints.onReceipt({ ...editor, botId: "other" }, "cms", { ...ref, action });
  expect(hints.onReceipt(watch, "cms", ref)).toBeDefined();
  hints.onReceipt(editor, "cms", { ...ref, action });
  expect(hints.onReceipt(watch, "cms", ref)).toBeUndefined();
});

it("bounds both the number and lifetime of notices", () => {
  vi.useFakeTimers();
  try {
    const hints = new NewsFollowups();
    for (let i = 0; i <= 256; i++) hints.refused(editor, "cms", String(i), followupReasons.prior);
    expect(hints.onReceipt(watch, "cms", { ...ref, article: "0" })).toBeUndefined();
    expect(hints.onReceipt(watch, "cms", ref)).toBeDefined();
    vi.advanceTimersByTime(86_400_000);
    expect(hints.onReceipt(watch, "cms", ref)).toBeUndefined();
  } finally { vi.useRealTimers(); }
});
