import { expect, it } from "vitest";
import { interruptionNotice } from "../src/engine/interruption.js";

const call = { tool: "send_email", approvalId: null, durationMs: null, errorCode: null, outcome: "running" } as const;

it.each(["connector_timeout", "connector_connection_lost", "connector_error", "tool_failed"] as const)(
  "prioritizes an unclear write over a later success after %s", errorCode => {
    const result = interruptionNotice("restart", [
      { ...call, outcome: "ok" },
      { ...call, outcome: "error", tool: "bildhantering__upload_image", errorCode },
    ]);
    expect(result.check).toBe(true);
    expect(result.message).toMatch(/utan kvitto.*Bildnotisen/);
    expect(result.message).not.toContain("Skicka meddelandet igen");
  },
);

it("identifies a tool stopped during execution separately from an unexecuted approval", () => {
  const abort = { ...call, outcome: "aborted", approvalId: "card" } as const;
  expect(interruptionNotice("shutdown", [abort, { ...call, outcome: "denied" },
    { ...call, outcome: "pending_approval" }, { ...call, outcome: "refused" },
    { ...call, outcome: "error", errorCode: "invalid_arguments" }]).check).toBe(false);
  expect(interruptionNotice("shutdown", [{ ...abort, durationMs: 0 }]).message).toMatch(/stängdes av.*utan kvitto.*Skickat/);
});

it("does not mistake a completed step for an absent receipt or a completed assignment", () => {
  const result = interruptionNotice("restart", [{ ...call, tool: "riks__publish_article", outcome: "ok" }]);
  expect(result.check).toBe(true);
  expect(result.message).toMatch(/fick svar.*publiceringsstatusen/);
  expect(result.message).not.toMatch(/utan kvitto|publicerades/);
});

it("keeps unknown tool names out of notifications", () => {
  expect(interruptionNotice("shutdown", [{ ...call, tool: "PRIVATE" }]).message).not.toContain("PRIVATE");
  expect(interruptionNotice("restart", []).check).toBe(false);
});
