import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readRelayInbox } from "../src/automation/relay-inbox.js";

const now = new Date("2026-03-08T14:00:00.000Z");
const secret = "whsec_synthetic-test-only";
const timestamp = now.toISOString();
const relay = {
  id: "evt-001", event: "message.received", timestamp,
  account: { id: "page_1", platform: "facebook", displayName: "BodenNytt" },
  conversation: { id: "t_123" },
  message: {
    id: "mid.123", conversationId: "t_123", platform: "messenger", source: "webhook",
    createdAt: timestamp, text: "Öppet hus på lördag 🥳", attachments: [],
  },
};

function sign(raw: Buffer) {
  return createHmac("sha256", secret).update(raw).digest("hex");
}
function parse(value: unknown) {
  const raw = Buffer.from(JSON.stringify(value));
  return readRelayInbox(secret, sign(raw), raw, now);
}
function message(value: unknown) {
  const result = parse(value);
  if (result.kind !== "message") throw new Error("Expected an inbound message, got " + result.kind);
  return result;
}

describe("Relay Messenger inbox", () => {
  it("verifies the raw UTF-8 bytes with the full secret and plain hex digest", () => {
    const raw = Buffer.from(JSON.stringify(relay, null, 2));
    const signature = sign(raw);
    expect(readRelayInbox(secret, signature, raw, now).kind).toBe("message");
    for (const other of ["", "sha256=" + signature, signature.slice(2), signature + "ff", "x".repeat(64), "0".repeat(64)]) {
      expect(readRelayInbox(secret, other, raw, now)).toEqual({ kind: "invalid" });
    }
    expect(readRelayInbox(secret.slice(6), signature, raw, now)).toEqual({ kind: "invalid" });
    expect(readRelayInbox(secret, signature, Buffer.from(JSON.stringify(relay)), now)).toEqual({ kind: "invalid" });
    for (const invalid of [Buffer.from("{"), Buffer.from([255]), Buffer.from("null")]) {
      expect(readRelayInbox(secret, sign(invalid), invalid, now)).toEqual({ kind: "invalid" });
    }
  });

  it("uses the signed event time, keeping retries through 72h and tolerating 5 min of clock skew", () => {
    const at = (offset: number) => parse({ ...relay, timestamp: new Date(now.getTime() + offset).toISOString() }).kind;
    expect(at(-72 * 3_600_000)).toBe("message");
    expect(at(-72 * 3_600_000 - 1)).toBe("invalid");
    expect(at(5 * 60_000)).toBe("message");
    expect(at(5 * 60_000 + 1)).toBe("invalid");
    expect(parse({ ...relay, timestamp: "2026-02-31T14:00:00.000Z" }).kind).toBe("invalid");
    expect(parse({ ...relay, timestamp: undefined }).kind).toBe("invalid");
  });

  it("recognizes tests without a job, ignores unrelated events and rejects malformed messages", () => {
    const test = { id: "evt-test", event: "webhook.test", timestamp, message: "Testhändelse" };
    expect(parse(test)).toEqual({ kind: "test" });
    expect(parse({ ...test, timestamp: "yesterday" })).toEqual({ kind: "invalid" });
    expect(parse({ ...test, event: "comment.received" })).toEqual({ kind: "ignored" });
    for (const invalid of [
      { ...relay, id: "" }, { ...relay, account: undefined }, { ...relay, message: null },
      { ...relay, account: { ...relay.account, accountId: "page_2" } },
      { ...relay, message: { ...relay.message, id: "", attachments: [] } },
      { ...relay, message: { ...relay.message, conversationId: "t_987" } },
      { ...relay, message: { ...relay.message, attachments: "file" } },
    ]) expect(parse(invalid)).toEqual({ kind: "invalid" });
  });

  it("accepts only inbound Facebook Messenger events", () => {
    for (const extra of [
      { direction: "out" }, { direction: "outbound" }, { isFromPage: true }, { is_echo: true },
      { fromPage: true }, { isEcho: true }, { outbound: true }, { source: "unknown" },
      { platform: "instagram" },
    ]) expect(parse({ ...relay, message: { ...relay.message, ...extra } })).toEqual({ kind: "ignored" });
    expect(parse({ ...relay, direction: "out" })).toEqual({ kind: "ignored" });
    expect(parse({ ...relay, account: { ...relay.account, platform: "instagram" } })).toEqual({ kind: "ignored" });
    expect(parse({ ...relay, message: { ...relay.message, direction: "in" } }).kind).toBe("message");
  });

  it("deduplicates across sync, redeliveries and conversation id changes, but separates pages and distinct messages", () => {
    const first = message(relay);
    const id = "local:page_1:456";
    const sync = message({ ...relay, id: "evt-002", conversation: { id },
      message: { ...relay.message, source: "sync", conversationId: id } });
    expect(first.eventId).toMatch(/^[a-f0-9]{64}$/);
    expect(sync.eventId).toBe(first.eventId);
    expect(message({ ...relay, account: { ...relay.account, id: "page_2" } }).eventId).not.toBe(first.eventId);
    expect(message({ ...relay, message: { ...relay.message, id: "mid.456" } }).eventId).not.toBe(first.eventId);
    expect(JSON.parse(sync.body.toString()).conversation).toEqual({
      id, url: "https://relay.notisen.se/status/inkorg/tradar/local%3Apage_1%3A456",
    });
  });

  it("keeps the page, text and generated admin link only, without names, tokens, API or supplied URLs", () => {
    const result = message({
      ...relay, token: "hidden", account: { ...relay.account, username: "hidden", access_token: "hidden" },
      conversation: { ...relay.conversation, participantName: "hidden", url: "https://example.invalid", apiUrl: "hidden" },
    });
    expect(result.accountId).toBe("page_1");
    expect(JSON.parse(result.body.toString())).toEqual({
      event: "message.received",
      account: { displayName: "BodenNytt" },
      message: { source: "webhook", platform: "messenger", createdAt: timestamp,
        attachmentCount: 0, attachmentTypes: [] },
      conversation: { id: "t_123", url: "https://relay.notisen.se/status/inkorg/tradar/t_123" },
    });
    for (const id of ["..", "t_123/404", "t_123?search=1", "local:page_2:456", "https://example.invalid"]) {
      expect(parse({ ...relay, conversation: { id }, message: { ...relay.message, conversationId: id } })).toEqual({ kind: "invalid" });
    }
  });

  it("accepts attachment-only messages and reduces webhook and sync metadata to counts and known types", () => {
    const attachments = [
      { type: "image", payload: { url: "https://example.invalid/image?token=hidden" } },
      { mime_type: "image/jpeg", name: "hidden" }, { mime_type: "application/pdf", file_url: "hidden" },
      { type: "https://example.invalid/file" },
    ];
    const result = message({ ...relay, message: { ...relay.message, source: "sync", text: "", attachments } });
    expect(JSON.parse(result.body.toString()).message).toMatchObject({
      source: "sync", attachmentCount: 4, attachmentTypes: ["image", "file", "other"],
    });
    expect(result.body.toString()).not.toMatch(/hidden|example\.invalid/);
  });

  it("keeps all reader text out of stored events and bot messages, including credentials", () => {
    const text = "Nyhet https://example.invalid?access_token=hidden mejl@example.invalid Bearer hidden nr_live_hidden";
    const result = message({ ...relay, message: { ...relay.message, text } });
    expect(result.body.toString() + result.notice).not.toContain("Nyhet");
    expect(result.body.toString()).not.toMatch(/hidden|example\.invalid|nr_live_|Bearer/);
  });
});
