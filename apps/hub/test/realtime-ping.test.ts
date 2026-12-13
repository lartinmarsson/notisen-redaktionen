import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RealtimeHub, type RealtimeSocket } from "../src/realtime/hub.js";

/** A socket that records what it was sent. */
function fakeSocket(readyState = 1): RealtimeSocket & { sent: string[] } {
  const sent: string[] = [];
  return { readyState, sent, send: (data: string) => void sent.push(data) };
}

describe("realtime heartbeat", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("pings every open socket on the interval, so the app can tell a dead connection from a quiet one", () => {
    const hub = new RealtimeHub(1000);
    const a = fakeSocket();
    const b = fakeSocket();
    const closing = fakeSocket(2);
    hub.add("u1", a);
    hub.add("u2", b);
    hub.add("u2", closing);

    vi.advanceTimersByTime(999);
    expect(a.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(a.sent.map((d) => JSON.parse(d))).toEqual([{ type: "ping" }]);
    expect(b.sent.map((d) => JSON.parse(d))).toEqual([{ type: "ping" }]);
    expect(closing.sent).toEqual([]);

    vi.advanceTimersByTime(2000);
    expect(a.sent).toHaveLength(3);
  });

  it("stops when no one is connected and starts again with the next socket", () => {
    const hub = new RealtimeHub(1000);
    const a = fakeSocket();
    const remove = hub.add("u1", a);
    vi.advanceTimersByTime(1000);
    expect(a.sent).toHaveLength(1);

    remove();
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);

    const b = fakeSocket();
    hub.add("u1", b);
    vi.advanceTimersByTime(1000);
    expect(b.sent).toHaveLength(1);
    expect(a.sent).toHaveLength(1);
  });

  it("a socket that throws on send does not stop the others", () => {
    const hub = new RealtimeHub(1000);
    const broken: RealtimeSocket = {
      readyState: 1,
      send: () => {
        throw new Error("gone");
      },
    };
    const ok = fakeSocket();
    hub.add("u1", broken);
    hub.add("u1", ok);
    vi.advanceTimersByTime(1000);
    expect(ok.sent).toHaveLength(1);
  });
});
