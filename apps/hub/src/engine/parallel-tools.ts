import type { GatewayOutcome, Invocation, ToolGateway } from "../gateway/gateway.js";
import type { ModelToolCall } from "../providers/types.js";

/** Speed: the run's status line while several reads run at once. */
export const GROUP_STATUS_LINE = "Hämtar från flera källor …";
const SESSION_READ_LIMIT = 3;

export interface GroupCall {
  inv: Invocation;
  lane: string;
}

/**
 * Speed: the calls from `start` on that may run at the same time — consecutive calls the gateway
 * says go straight through (ToolGateway.concurrency). Each is judged, and later invoked, with the
 * state it would see if the calls ran in turn: once an earlier call in the group may return outside
 * content, the later ones count as tainted (so the leak guard applies as before). null unless at
 * least two calls qualify; the caller then runs the call alone, as always.
 */
export async function concurrentGroup(
  gateway: ToolGateway,
  base: Omit<Invocation, "call">,
  calls: readonly ModelToolCall[],
  start: number,
): Promise<GroupCall[] | null> {
  if (calls.length - start < 2) return null;
  const group: GroupCall[] = [];
  const serial = new Set<string>();
  let tainted = base.tainted;
  let untrustedMail = base.untrustedMail;
  for (let j = start; j < calls.length; j++) {
    const inv: Invocation = { ...base, call: calls[j]!, tainted, untrustedMail };
    const ok = await gateway.concurrency(inv);
    if (!ok) break;
    if (ok.parallelRead) inv.parallelRead = ok.parallelRead;
    group.push({ inv, lane: ok.lane });
    if (!ok.parallelRead) serial.add(ok.lane);
    if (ok.taints) tainted = true;
    if (ok.untrustedMail) untrustedMail = true;
  }
  if (group.length < 2) return null;
  // Only split a session if every read on it qualifies. Keep identical calls in
  // order and cap concurrency even when the model asks for a very long list.
  const lanes = new Map<string, Map<string, number>>();
  for (const g of group) {
    if (serial.has(g.lane)) continue;
    let slots = lanes.get(g.lane);
    if (!slots) {
      slots = new Map();
      lanes.set(g.lane, slots);
    }
    const key = g.inv.call.name + "\0" + g.inv.call.arguments;
    if (!slots.has(key)) slots.set(key, slots.size % SESSION_READ_LIMIT);
    g.lane += `:${slots.get(key)}`;
  }
  return group;
}

/**
 * Runs a group through gateway.invoke (every call as usual: log rows, rules and guards). Lanes run
 * at the same time; calls on one lane run one after the other. Outcomes in the model's
 * order. Waits for every call to settle, so nothing runs on after the caller has gone on.
 */
export async function runGroup(gateway: ToolGateway, group: readonly GroupCall[]): Promise<PromiseSettledResult<GatewayOutcome>[]> {
  const results: Promise<GatewayOutcome>[] = [];
  const tails = new Map<string, Promise<unknown>>();
  for (const g of group) {
    const prev = tails.get(g.lane) ?? Promise.resolve();
    const p = prev.then(() => {
      g.inv.signal.throwIfAborted();
      return gateway.invoke(g.inv);
    });
    tails.set(g.lane, p.catch(() => undefined));
    results.push(p);
  }
  return Promise.allSettled(results);
}
