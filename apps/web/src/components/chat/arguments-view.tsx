import type { JsonObject } from "@redaktionen/shared";
import { argLabel } from "@/lib/labels";

const LONG_KEYS = new Set(["body", "content", "text"]);

export function isLongValue(key: string, value: unknown): boolean {
  return LONG_KEYS.has(key) || (typeof value === "string" && (value.length > 80 || value.includes("\n")));
}

/** Objects and arrays: shown as structure, edited as JSON. */
export function isStructured(value: unknown): value is object {
  return typeof value === "object" && value !== null;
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

function Primitive({ name, value }: { name: string; value: unknown }) {
  if (value === null || value === undefined) return <span className="text-text-3">(tomt)</span>;
  if (typeof value === "boolean") return <span className="font-medium">{value ? "Ja" : "Nej"}</span>;
  if (typeof value === "string" && isLongValue(name, value)) {
    return (
      <div className="max-h-72 overflow-y-auto rounded-md border border-line bg-surface-2 px-3 py-2 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        {value}
      </div>
    );
  }
  if (typeof value === "string" && value === "") return <span className="text-text-3">(tom text)</span>;
  return (
    <span className="font-medium [overflow-wrap:anywhere] whitespace-pre-wrap">
      {name === "scope" && typeof value === "string" ? (SCOPE_LABELS[value] ?? value) : String(value)}
    </span>
  );
}

const MAX_DEPTH = 5;

/** Any JSON value, readable: nested objects as indented lists, arrays as numbered items. */
function Value({ name, value, depth }: { name: string; value: unknown; depth: number }) {
  if (!isStructured(value)) return <Primitive name={name} value={value} />;
  if (depth >= MAX_DEPTH) {
    return (
      <pre className="max-h-60 overflow-auto rounded-md border border-line bg-surface-2 px-3 py-2 text-[12.5px] [overflow-wrap:anywhere] whitespace-pre-wrap">
        {JSON.stringify(value, null, 2)}
      </pre>
    );
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-text-3">(tom lista)</span>;
    const simple = value.every((v) => !isStructured(v) && !(typeof v === "string" && isLongValue(name, v)));
    if (simple) {
      return (
        <ul className="flex flex-wrap gap-1.5" data-arg-list>
          {value.map((v, i) => (
            <li key={i} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[13px] [overflow-wrap:anywhere]">
              {v === null ? "(tomt)" : typeof v === "boolean" ? (v ? "Ja" : "Nej") : String(v)}
            </li>
          ))}
        </ul>
      );
    }
    return (
      <ol className="flex flex-col gap-2">
        {value.map((v, i) => (
          <li key={i} className="flex gap-2">
            <span className="tabular pt-px text-text-3">{i + 1}.</span>
            <div className="min-w-0 flex-1">
              <Value name={name} value={v} depth={depth + 1} />
            </div>
          </li>
        ))}
      </ol>
    );
  }
  const entries = orderedEntries(value as JsonObject);
  if (entries.length === 0) return <span className="text-text-3">(tomt)</span>;
  return (
    <dl className="grid grid-cols-1 gap-x-3 gap-y-1.5 border-l-2 border-line pl-3 sm:grid-cols-[minmax(56px,auto)_1fr]">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="pt-px text-text-3 [overflow-wrap:anywhere] max-sm:-mb-1 max-sm:text-xs">{argLabel(k)}</dt>
          <dd className="min-w-0" data-arg={k}>
            <Value name={k} value={v} depth={depth + 1} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Exact arguments, labelled. Any JSON shape is readable: nested objects, arrays and long
 * strings. `previous` marks fields that the owner changed (shown struck through under the new value).
 */
export function ArgumentsView({ args, previous }: { args: JsonObject; previous?: JsonObject | null }) {
  const entries = orderedEntries(args);
  if (entries.length === 0) return <p className="text-[13px] text-text-3">Inga argument.</p>;
  return (
    <dl className="grid grid-cols-[minmax(64px,auto)_1fr] gap-x-4 gap-y-2 text-[13.5px]">
      {entries.map(([key, value]) => {
        const changed = previous && JSON.stringify(previous[key]) !== JSON.stringify(value);
        return (
          <div key={key} className="contents">
            <dt className="pt-px text-text-3 [overflow-wrap:anywhere]">{argLabel(key)}</dt>
            <dd className="min-w-0" data-arg={key}>
              <Value name={key} value={value} depth={0} />
              {changed && (
                <span className="mt-0.5 block text-xs text-text-3">
                  Botens förslag: <s className="whitespace-pre-wrap">{displayValue(previous[key]) || "–"}</s>
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
