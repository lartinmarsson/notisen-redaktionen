import { type ConnectorTriggerFilter, type ConnectorTriggerKind, FILE_TYPE_GROUPS, type TriggerSourcePaths } from "@redaktionen/shared";
import type { ConnectorRow } from "../connectors/types.js";
import type { ConnectorTriggerStoredItem } from "../db/schema.js";

/**
 * M7 step C (R-08): how a connector is polled for new mail or new files. A source turns the trigger into the
 * tool's arguments and the tool's result into items. Step 1 has one implementation, the admin's generic
 * mapping (a tool, its arguments with placeholders, and JSON paths). Step 2 adds presets (Gmail, Drive) as
 * data in PRESETS: a preset translates the filter into the service's own query and knows its result shape;
 * nothing else in the trigger service changes.
 */

/** Longest snippet kept per item (what the run sees, marked as data). */
export const SNIPPET_MAX = 300;
const FIELD_MAX = 300;

/** What a poll knows when it builds the tool's arguments. */
export interface PollQuery {
  /** Look back to this time (the last good poll, with an overlap; a baseline looks back a day). */
  since: Date;
  filter: ConnectorTriggerFilter;
}

/** An extracted item; `externalId` null when the result had none (it never fires). */
export type ExtractedItem = Omit<ConnectorTriggerStoredItem, "externalId"> & { externalId: string | null };

export class ExtractError extends Error {
  constructor(
    message: string,
    readonly code: "bad_result" | "no_items",
  ) {
    super(message);
    this.name = "ExtractError";
  }
}

export interface TriggerSourceImpl {
  kind: ConnectorTriggerKind;
  /** The server's own tool name. */
  tool: string;
  /** null = the generic mapping. */
  preset: string | null;
  arguments(q: PollQuery): Record<string, unknown>;
  /** Items from the tool's raw CallToolResult; throws ExtractError when the result cannot be read. */
  extract(result: unknown): ExtractedItem[];
  /** True when the server already filters by folder (the hub then lets items without a folder through). */
  serverFiltersFolder: boolean;
}

/**
 * A built-in mapping for a known service (step 2). `matches` decides whether it can serve a connector; the
 * admin still turns it on per connector (a source row with `preset` set), so nothing polls by surprise.
 */
export interface TriggerPreset {
  id: string;
  kind: ConnectorTriggerKind;
  label: string;
  matches(connector: ConnectorRow, toolNames: readonly string[]): boolean;
  build(connector: ConnectorRow): TriggerSourceImpl;
}

/** Step 2 adds Gmail ("Nytt mejl") and Drive ("Ny fil") here. */
export const PRESETS: readonly TriggerPreset[] = [];

export function presetById(id: string): TriggerPreset | null {
  return PRESETS.find((p) => p.id === id) ?? null;
}

// ------------------------------------------------------------------ the generic mapping

export interface GenericMapping {
  kind: ConnectorTriggerKind;
  tool: string;
  arguments: Record<string, unknown>;
  paths: TriggerSourcePaths;
}

export function genericSource(m: GenericMapping): TriggerSourceImpl {
  return {
    kind: m.kind,
    tool: m.tool,
    preset: null,
    arguments: (q) => fillPlaceholders(m.arguments, q) as Record<string, unknown>,
    extract: (result) => extractItems(resultJson(result), m.paths),
    serverFiltersFolder: JSON.stringify(m.arguments).includes("{{folder}}"),
  };
}

const PLACEHOLDER = /\{\{\s*(since|sinceUnix|sinceDate|folder|query)\s*\}\}/g;

function placeholderValue(name: string, q: PollQuery): string | number {
  switch (name) {
    case "since":
      return q.since.toISOString();
    case "sinceUnix":
      return Math.floor(q.since.getTime() / 1000);
    case "sinceDate":
      return q.since.toISOString().slice(0, 10);
    case "folder":
      return q.filter.folder ?? "";
    case "query":
      return q.filter.words.join(" ");
    default:
      return "";
  }
}

/** Replaces placeholders in every string; a string that is only `{{sinceUnix}}` becomes a number. */
export function fillPlaceholders(v: unknown, q: PollQuery): unknown {
  if (typeof v === "string") {
    const whole = /^\{\{\s*sinceUnix\s*\}\}$/.exec(v);
    if (whole) return placeholderValue("sinceUnix", q);
    return v.replace(PLACEHOLDER, (_, name: string) => String(placeholderValue(name, q)));
  }
  if (Array.isArray(v)) return v.map((x) => fillPlaceholders(x, q));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillPlaceholders(x, q)]));
  return v;
}

/** The result as JSON: structuredContent if the server gave it, else its text content parsed as JSON. */
export function resultJson(result: unknown): unknown {
  const r = (result ?? {}) as { structuredContent?: unknown; content?: unknown };
  if (r.structuredContent !== undefined && r.structuredContent !== null) return r.structuredContent;
  const texts = (Array.isArray(r.content) ? r.content : [])
    .filter(
      (c): c is { type: "text"; text: string } =>
        !!c && (c as { type?: unknown }).type === "text" && typeof (c as { text?: unknown }).text === "string",
    )
    .map((c) => c.text);
  if (!texts.length) throw new ExtractError("Svaret innehöll ingen text eller strukturerad data.", "bad_result");
  const joined = texts.join("\n").trim();
  try {
    return JSON.parse(joined);
  } catch {
    // Several text blocks, each JSON: an array of them.
    try {
      return texts.map((t) => JSON.parse(t));
    } catch {
      throw new ExtractError("Svaret var inte JSON, så inga poster kunde läsas ut.", "bad_result");
    }
  }
}

/** `a.b[0].c`; "" or "$" is the value itself. */
export function getPath(value: unknown, path: string | null | undefined): unknown {
  const p = (path ?? "").trim();
  if (p === "" || p === "$") return value;
  const tokens = [...p.replace(/^\$\.?/, "").matchAll(/([^.[\]]+)|\[(\d+)\]/g)];
  let cur: unknown = value;
  for (const t of tokens) {
    if (cur === null || cur === undefined) return undefined;
    if (t[2] !== undefined) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(t[2])];
    } else {
      if (typeof cur !== "object") return undefined;
      cur = (cur as Record<string, unknown>)[t[1]!];
    }
  }
  return cur;
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/** A field as text: strings and numbers as they are; a person object as "Namn <adress>"; an array: its first value. */
export function textOf(v: unknown, max = FIELD_MAX): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v.trim() ? clip(v, max) : null;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.length ? textOf(v[0], max) : null;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim() : "";
    const addr = [o.email, o.address, o.emailAddress].find((x): x is string => typeof x === "string" && !!x.trim());
    if (name && addr) return clip(`${name} <${addr.trim()}>`, max);
    if (name || addr) return clip(name || addr!, max);
    if (typeof o.value === "string") return clip(o.value, max);
  }
  return null;
}

/** A time: an ISO/RFC string, or epoch seconds or milliseconds. */
export function timeOf(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  let d: Date;
  if (typeof v === "number") d = new Date(v < 1e12 ? v * 1000 : v);
  else if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    d = new Date(n < 1e12 ? n * 1000 : n);
  } else if (typeof v === "string") d = new Date(v);
  else return null;
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Attachments: a boolean, a count, a list (non-empty = yes), or "true"/"false"; null when it says nothing. */
export function attachmentsOf(v: unknown): boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "true" || s === "yes" || s === "ja") return true;
    if (s === "false" || s === "no" || s === "nej") return false;
    if (/^\d+$/.test(s)) return Number(s) > 0;
  }
  return null;
}

/** A mime type, lower case, without parameters ("application/pdf"); null when it is not one. */
function mimeOf(v: unknown): string | null {
  const s = textOf(v, 200)?.toLowerCase().split(";")[0]!.trim();
  return s && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(s) ? s : null;
}

/** Only http(s) links are kept. */
function linkOf(v: unknown): string | null {
  const s = textOf(v, 2000);
  return s && /^https?:\/\//i.test(s) ? s : null;
}

export function extractItems(json: unknown, paths: TriggerSourcePaths): ExtractedItem[] {
  const list = getPath(json, paths.items);
  if (!Array.isArray(list)) {
    throw new ExtractError(`Sökvägen "${paths.items || "$"}" pekar inte på en lista i svaret.`, "no_items");
  }
  return list.map((raw) => {
    const id = textOf(getPath(raw, paths.id), 500);
    return {
      externalId: id,
      title: paths.title ? textOf(getPath(raw, paths.title)) : null,
      from: paths.from ? textOf(getPath(raw, paths.from)) : null,
      time: paths.time ? timeOf(getPath(raw, paths.time)) : null,
      link: paths.link ? linkOf(getPath(raw, paths.link)) : null,
      snippet: paths.snippet ? textOf(getPath(raw, paths.snippet), SNIPPET_MAX) : null,
      folder: paths.folder ? textOf(getPath(raw, paths.folder)) : null,
      // Only when the source maps them, so items of other sources look as before.
      ...(paths.attachments ? { hasAttachment: attachmentsOf(getPath(raw, paths.attachments)) } : {}),
      ...(paths.mime ? { mime: mimeOf(getPath(raw, paths.mime)) } : {}),
    };
  });
}

// ------------------------------------------------------------------ the owner's filter

/** `*` any characters, `?` one; case-insensitive, the whole name. */
export function globMatches(pattern: string, name: string): boolean {
  const re = new RegExp(
    `^${pattern
      .split("")
      .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
      .join("")}$`,
    "i",
  );
  return re.test(name);
}

const has = (hay: string | null, needle: string) => (hay ?? "").toLowerCase().includes(needle.toLowerCase());

/** "image/*" matches "image/png"; anything else must be equal. */
function mimeMatches(pattern: string, mime: string): boolean {
  return pattern.endsWith("/*") ? mime.startsWith(pattern.slice(0, -1)) : pattern === mime;
}

/** The extension of a file name, lower case with the dot (".pdf"); null without one. */
function extensionOf(name: string | null): string | null {
  const m = name ? /\.([a-z0-9]{1,10})$/i.exec(name.trim()) : null;
  return m ? `.${m[1]!.toLowerCase()}` : null;
}

/** M8 step B: any entry (group, mime type or extension) matches the item's mime type or its name's extension. */
export function fileTypeMatches(entries: readonly string[], item: Pick<ExtractedItem, "title" | "mime">): boolean {
  const mime = item.mime ?? null;
  const ext = extensionOf(item.title);
  return entries.some((raw) => {
    const e = raw.trim().toLowerCase();
    const group = (FILE_TYPE_GROUPS as Record<string, { mimes: readonly string[]; extensions: readonly string[] }>)[e];
    if (group) return (!!mime && group.mimes.some((p) => mimeMatches(p, mime))) || (!!ext && group.extensions.includes(ext));
    if (e.startsWith(".")) return ext === e;
    return !!mime && mimeMatches(e, mime);
  });
}

/** All set parts must match (R-08). `serverFiltersFolder`: an item without a folder passes the folder filter. */
export function filterMatches(filter: ConnectorTriggerFilter, item: ExtractedItem, serverFiltersFolder: boolean): boolean {
  if (filter.from && !has(item.from, filter.from)) return false;
  if (filter.subject && !has(item.title, filter.subject)) return false;
  if (filter.words.length && !filter.words.some((w) => has(item.title, w) || has(item.from, w) || has(item.snippet, w))) return false;
  if (filter.folder) {
    if (item.folder === null ? !serverFiltersFolder : !has(item.folder, filter.folder)) return false;
  }
  if (filter.namePattern && !(item.title && globMatches(filter.namePattern, item.title))) return false;
  // M8 step B: unknown (the source does not say) never matches a set attachment filter.
  if (filter.hasAttachment === true && item.hasAttachment !== true) return false;
  if (filter.hasAttachment === false && item.hasAttachment !== false) return false;
  if (filter.fileTypes?.length && !fileTypeMatches(filter.fileTypes, item)) return false;
  return true;
}

export function normalizeFilter(f: Partial<ConnectorTriggerFilter> | undefined): ConnectorTriggerFilter {
  return {
    from: f?.from?.trim() || null,
    subject: f?.subject?.trim() || null,
    words: [...new Set((f?.words ?? []).map((w) => w.trim()).filter(Boolean))],
    folder: f?.folder?.trim() || null,
    namePattern: f?.namePattern?.trim() || null,
    hasAttachment: typeof f?.hasAttachment === "boolean" ? f.hasAttachment : null,
    fileTypes: [...new Set((f?.fileTypes ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
  };
}
