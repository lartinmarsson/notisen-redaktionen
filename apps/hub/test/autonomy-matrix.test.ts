import type { ActionCategory, ApprovalReason, BotAutonomy, ToolRule } from "@redaktionen/shared";
import { expect, it } from "vitest";
import { z } from "zod";
import type { AppContext } from "../src/context.js";
import { ToolGateway, type Invocation } from "../src/gateway/gateway.js";
import { defineTool, type RegisteredTool } from "../src/gateway/types.js";

// One pass covers every policy combination below. Extra passes repeat the
// decisions with different argument values and limits, not different policies.
const rounds = Number(process.env.STRINGER_POLICY_ROUNDS ?? 1);
const modes = ["normal", "scan", "reflection", "part", "choice"] as const;
const levels = ["ask", "independent", "free"] as const;
const grants = ["default", "allow", "ask", "once", "previous", "block", "disabled"] as const;
const bounded = [...grants, "inside", "outside"] as const;
type Mode = typeof modes[number];
type Grant = typeof bounded[number];
type Policy = "read" | "draft" | "memory" | "settings" | "send" | "high" | "forbidden";
type Decision = "execute" | "refused" | "rule" | "confirm" | "external_content";
type Offer = NonNullable<Parameters<ToolGateway["effectiveRule"]>[2]>;

function fixture(name: string, policy: Policy, ...categories: ActionCategory[]) {
  const tool = defineTool({
    name, description: "Lokalt räkneexempel.",
    schema: z.strictObject({ size: z.number(), text: z.string() }),
    toolClass: policy === "read" ? "read" : "write",
    categories,
    writesMemory: policy === "memory",
    alwaysAsk: policy === "settings",
    taintNote: policy === "settings" ? "Kontrollera inställningen." : undefined,
    statusLine: () => name, summarize: () => name,
    async execute() { throw new Error("The decision matrix must never invoke a real tool"); },
  });
  return { policy, tool, cases: policy === "draft" || policy === "send" ? bounded : grants };
}

// Expectations are independent of the production category lists. Mixed tools
// must follow the stronger rule, regardless of category order.
const fixtures = [
  fixture("local_read", "read"), fixture("local_draft", "draft"),
  fixture("remember", "memory"), fixture("local_settings", "settings"),
  fixture("local_publish", "send", "send_external"),
  fixture("local_booking", "high", "pay_or_book"),
  fixture("local_signature", "high", "sign"),
  fixture("local_delete", "high", "delete"),
  fixture("local_mixed", "high", "send_external", "sign"),
  fixture("local_transfer", "forbidden", "move_money"),
  fixture("local_security", "forbidden", "change_security"),
  fixture("local_trade", "forbidden", "trade_securities"),
  fixture("local_blocked_mixed", "forbidden", "change_security", "send_external"),
];

function expected(policy: Policy, grant: Grant, mode: Mode, level: BotAutonomy, tainted: boolean): Decision {
  if (policy === "forbidden" || grant === "block" || grant === "disabled") return "refused";
  // A fresh choice represents the exact action the owner just selected. It
  // cannot authorize memory or settings, which require their own flow.
  if (mode === "choice") return policy === "memory" || policy === "settings" ? "refused" : "execute";
  if (mode !== "normal") return policy === "read" && (grant === "default" || grant === "allow") ? "execute" : "refused";
  if (policy === "settings") return tainted ? "external_content" : "confirm";
  if (policy === "memory" && tainted) return "external_content";
  if (grant === "outside") return "rule";
  // Even an earlier grant of this very tool applies only to a clean turn.
  if (tainted && (policy === "send" || policy === "high")) return "external_content";
  if (grant === "ask" || grant === "once") return "rule";
  if (grant === "default" && (policy === "high" || (policy === "send" && level !== "free"))) return "rule";
  return "execute";
}

function makeOffer(name: string, grant: Grant, autonomy: BotAutonomy, size: number): Offer {
  const offer: Offer = { autonomy, byTool: new Map(), writeAllowed: new Set() };
  if (grant === "default") return offer;
  const rule: ToolRule = grant === "previous" || grant === "once" ? "ask_once_per_run"
    : grant === "inside" || grant === "outside" ? "allow_within" : grant === "disabled" ? "allow" : grant;
  offer.byTool.set(name, {
    botId: "bot", tool: name, rule, enabled: grant !== "disabled", updatedAt: new Date(0),
    limits: rule === "allow_within" ? [{ arg: "size", op: "max", value: grant === "inside" ? size : size - 1 }] : null,
  });
  return offer;
}

it("checks autonomy, locked modes, effective grants and content trust at the gateway", { timeout: 60_000 }, async () => {
  expect(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 1000).toBe(true);
  const tools = new Map(fixtures.map(({ tool }) => [tool.name, tool]));
  // Only an in-memory registry. There is deliberately no DB, connector, network
  // transport or model. Retain the real effectiveRule() with synthetic rows.
  const gateway = new ToolGateway({ tools } as unknown as AppContext);
  const effective = gateway.effectiveRule.bind(gateway);
  let offer: Offer;
  const decisions: string[] = [];
  Object.assign(gateway, {
    effectiveRule: (id: string, tool: RegisteredTool) => effective(id, tool, offer),
    park: (_inv: Invocation, _tool: RegisteredTool, _args: unknown, reason: ApprovalReason) => {
      decisions.push(reason);
      return { kind: "approval_required", approvalId: "local", toolCallId: "local" };
    },
    execute: () => {
      decisions.push("execute");
      return { ok: true, content: "Lokalt", external: false, imageIds: [], links: [] };
    },
    recordImmediate: (_inv: Invocation, _tool: RegisteredTool, _args: unknown, outcome: string) => {
      decisions.push(outcome);
    },
  });
  const signal = new AbortController().signal;
  const totals: Record<Decision, number> = { execute: 0, refused: 0, rule: 0, confirm: 0, external_content: 0 };
  let checked = 0;
  for (let size = 1; size <= rounds; size++) {
    const args = JSON.stringify({ size, text: "Lokalt utkast " + size });
    for (const { policy, tool, cases } of fixtures) for (const level of levels) for (const grant of cases) {
      offer = makeOffer(tool.name, grant, level, size);
      for (const mode of modes) for (const tainted of [false, true]) {
        decisions.length = 0;
        const result = await gateway.invoke({
          botId: "bot", runId: "run", threadId: "thread", ownerId: "owner", signal,
          call: { id: "local-" + checked, name: tool.name, arguments: args },
          // No explicit owner directive. The memory fixture tests only the gate
          // before persistence. Owner-sourced rules have separate integration tests.
          humanSourceMessageId: null, tainted,
          approvedOnceTools: grant === "previous" ? [tool.name] : [],
          scan: mode === "scan", reflection: mode === "reflection", researchPart: mode === "part",
          preApproved: mode === "choice",
        });
        const want = expected(policy, grant, mode, level, tainted);
        const kind = want === "execute" || want === "refused" ? "result" : "approval_required";
        if (result.kind !== kind || decisions.length !== 1 || decisions[0] !== want) {
          throw new Error(JSON.stringify({ size, tool: tool.name, level, grant, mode, tainted, want, decisions, kind: result.kind }));
        }
        totals[want]++;
        checked++;
      }
    }
  }
  const perRound = fixtures.reduce((sum, f) => sum + f.cases.length, 0) * levels.length * modes.length * 2;
  expect(checked).toBe(rounds * perRound);
  expect(Object.values(totals).every(total => total > 0)).toBe(true);
  console.info("autonomy-matrix", JSON.stringify({ rounds, perRound, checked, totals }));
});
