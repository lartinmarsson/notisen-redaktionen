import type { JsonObject } from "@redaktionen/shared";
import { argLabel } from "@/lib/labels";

const LONG_KEYS = new Set(["body", "content", "text"]);

export function isLongValue(key: string, value: unknown): boolean {
  return LONG_KEYS.has(key) || (typeof value === "string" && (value.length > 80 || value.includes("\n")));
}

const ORDER = ["to", "subject", "url", "path", "scope", "text", "body", "content"];

/** Arguments in a reading order: recipient and subject before the text. */
export function orderedEntries(args: JsonObject): [string, unknown][] {
  const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
  return Object.entries(args).sort(([a], [b]) => rank(a) - rank(b));
}

const SCOPE_LABELS: Record<string, string> = { user: "Om dig (alla dina bots)", bot: "Bara den här boten" };

export function displayValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  return JSON.stringify(value, null, 2);
}

/**
 * Exact arguments, labelled. `previous` marks fields that the owner changed (shown struck
 * through under the new value).
 */
export function ArgumentsView({ args, previous }: { args: JsonObject; previous?: JsonObject | null }) {
  const entries = orderedEntries(args);
  if (entries.length === 0) return <p className="text-[13px] text-text-3">Inga argument.</p>;
  return (
    <dl className="grid grid-cols-[minmax(64px,auto)_1fr] gap-x-4 gap-y-2 text-[13.5px]">
      {entries.map(([key, value]) => {
        const changed = previous && JSON.stringify(previous[key]) !== JSON.stringify(value);
        const long = isLongValue(key, value);
        return (
          <div key={key} className="contents">
            <dt className="pt-px text-text-3">{argLabel(key)}</dt>
            <dd className="min-w-0" data-arg={key}>
              {long ? (
                <div className="max-h-72 overflow-y-auto rounded-md border border-line bg-surface-2 px-3 py-2 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {displayValue(value)}
                </div>
              ) : (
                <span className="font-medium [overflow-wrap:anywhere] whitespace-pre-wrap">
                  {key === "scope" && typeof value === "string" ? (SCOPE_LABELS[value] ?? value) : displayValue(value)}
                </span>
              )}
              {changed && (
                <span className="mt-0.5 block text-xs text-text-3">
                  Botens förslag: <s>{displayValue(previous[key]) || "–"}</s>
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
