import { limitText, type ToolLimit } from "@redaktionen/shared";
import { isForbidden } from "./rules.js";
import type { RegisteredTool } from "./types.js";

/**
 * "Tillåt inom gränser" (rule allow_within): where it may apply. The same principle as the app's
 * "Läsa och skriva utan att fråga" (connectorWriteRuleCovers): only a write that at most sends something
 * (send_external) or an ordinary write – never delete, pay/book, sign or a G-06 category, never a tool that
 * always asks or has its own flow (browser, vault, ask_owner, ask_bot, hand_off, research, search_tools),
 * and an app tool only once an admin has reviewed it.
 */
export function limitsAllowed(tool: RegisteredTool): boolean {
  return (
    tool.toolClass === "write" &&
    !tool.allowedRules &&
    !tool.alwaysAsk &&
    !tool.browser &&
    !tool.approvalPolicy &&
    !tool.prepareApproval &&
    !tool.asksOwner &&
    !tool.startsExchange &&
    !tool.startsHandoff &&
    !tool.startsLogin &&
    (!tool.connector || tool.reviewed === true) &&
    !isForbidden(tool.categories) &&
    tool.categories.every((c) => c === "send_external")
  );
}

/** The value at "a.b.c" in the arguments; undefined when any step is missing. */
function valueAt(args: Record<string, unknown>, path: string): unknown {
  let cur: unknown = args;
  for (const key of path.split(".")) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

const UNIT = /(kr\.?|kronor|sek|:-|%)$/i;

/** A number, also in text: "4 500 kr", "10%", "1,5". null when it cannot be read as one number. */
export function parseLimitNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  let s = v.trim().replace(/[\s  ]/g, "");
  s = s.replace(UNIT, "");
  s = s.replace(",", ".");
  if (!/^[-+]?(\d+(\.\d+)?|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** The texts a text limit checks: a string, or every element of a list (a number counts as its text). */
function texts(v: unknown): string[] | null {
  const one = (x: unknown) => (typeof x === "string" ? x : typeof x === "number" || typeof x === "boolean" ? String(x) : null);
  if (Array.isArray(v)) {
    const out = v.map(one);
    return out.length && out.every((x) => x !== null) ? (out as string[]) : null;
  }
  const s = one(v);
  return s === null ? null : [s];
}

/** The addresses in a value: a list, or text separated by comma or semicolon; "Namn <a@b.se>" gives a@b.se. */
function addresses(v: unknown): string[] | null {
  const list = texts(v);
  if (!list) return null;
  const out = list
    .flatMap((s) => s.split(/[,;]/))
    .map((s) => {
      const angle = /<([^>]*)>/.exec(s);
      return (angle ? angle[1]! : s).trim();
    })
    .filter((s) => s.length > 0);
  return out.length ? out : null;
}

const quote = (s: string) => `"${s.length > 80 ? `${s.slice(0, 80)}…` : s}"`;

/** Why one limit does not hold for these arguments (Swedish), or null when it holds. */
export function brokenLimit(limit: ToolLimit, args: Record<string, unknown>): string | null {
  const v = valueAt(args, limit.arg);
  if (v === undefined || v === null || v === "") return `${limit.arg} saknas i anropet`;
  switch (limit.op) {
    case "max":
    case "min": {
      const n = parseLimitNumber(v);
      if (n === null) return `${limit.arg} ${typeof v === "string" ? quote(v) : "(inget tal)"} går inte att läsa som ett tal`;
      if (limit.op === "max" && n > limit.value) return `${limit.arg} ${n} är mer än ${limit.value}`;
      if (limit.op === "min" && n < limit.value) return `${limit.arg} ${n} är mindre än ${limit.value}`;
      return null;
    }
    case "one_of": {
      const list = texts(v);
      if (!list) return `${limit.arg} är ingen text`;
      const allowed = limit.values.map((x) => x.toLowerCase());
      const bad = list.find((s) => !allowed.includes(s.trim().toLowerCase()));
      return bad === undefined ? null : `${limit.arg} ${quote(bad)} är inte ${limit.values.length === 1 ? limit.values[0] : `en av ${limit.values.join(", ")}`}`;
    }
    case "not_contains": {
      const list = texts(v) ?? [JSON.stringify(v)];
      const hay = list.join("\n").toLowerCase();
      const word = limit.values.find((w) => hay.includes(w.toLowerCase()));
      return word === undefined ? null : `${limit.arg} innehåller ${quote(word)}`;
    }
    case "ends_with": {
      const list = addresses(v);
      if (!list) return `${limit.arg} saknas i anropet`;
      const ends = limit.values.map((x) => x.toLowerCase());
      const bad = list.find((s) => !ends.some((e) => s.toLowerCase().endsWith(e)));
      return bad === undefined ? null : `${limit.arg} ${quote(bad)} slutar inte på ${limit.values.join(" eller ")}`;
    }
  }
}

/** Every broken limit, in order (empty: all hold). */
export function brokenLimits(limits: readonly ToolLimit[], args: Record<string, unknown>): string[] {
  return limits.map((l) => brokenLimit(l, args)).filter((x): x is string => x !== null);
}

/** How an outside-limits card's summary starts (the app and decideApproval recognise the card by it). */
export const OUTSIDE_LIMITS_PREFIX = "Utanför gränsen:";

/** "Utanför gränsen: rabatt 15 är mer än 10" – the first line of the card. */
export function outsideLimitsNote(broken: readonly string[]): string {
  return `${OUTSIDE_LIMITS_PREFIX} ${broken.join("; ")}.`;
}

/** The limits in plain text for the log: "rabatt ≤ 10, till slutar på @notisen.se". */
export function limitsText(limits: readonly ToolLimit[]): string {
  return limits.map(limitText).join(", ");
}

/**
 * Whether the argument path exists in the tool's JSON schema. True when the schema does not say
 * (no properties listed at some step): the limit is then checked on the call as it comes.
 */
export function argInSchema(schema: Record<string, unknown>, path: string): boolean {
  let node: unknown = schema;
  for (const key of path.split(".")) {
    if (!node || typeof node !== "object") return true;
    const props = (node as Record<string, unknown>).properties;
    if (!props || typeof props !== "object") return true;
    if (!Object.prototype.hasOwnProperty.call(props, key)) return false;
    node = (props as Record<string, unknown>)[key];
  }
  return true;
}
