import { stripControl } from "./classify.js";

/**
 * Turns an MCP CallToolResult into text for the model. Text is kept (capped); images, audio
 * and resources become a short note — we do not pass binary content to models yet. Text that is
 * JSON is written compactly first (lossless), so less of a result is lost to the cap and the
 * next model call reads fewer tokens.
 */
export function formatToolResult(result: unknown, maxChars: number): { text: string; isError: boolean; empty?: true } {
  const r = (result ?? {}) as {
    content?: unknown;
    structuredContent?: unknown;
    isError?: unknown;
    toolResult?: unknown;
  };
  const parts: string[] = [];
  const content = Array.isArray(r.content) ? r.content : [];
  for (const item of content) parts.push(describeItem(item));
  let joined = stripControl(parts.join("\n\n")).trim();
  if (!joined && r.structuredContent != null) joined = stripControl(safeJson(r.structuredContent)).trim();
  if (!joined && r.toolResult != null) joined = stripControl(typeof r.toolResult === "string" ? r.toolResult : safeJson(r.toolResult)).trim();
  if (!joined) return { text: "(Verktyget returnerade inget innehåll.)", isError: r.isError === true, empty: true };
  return { text: cap(joined, maxChars), isError: r.isError === true };
}

function describeItem(item: unknown): string {
  const it = (item ?? {}) as Record<string, unknown>;
  switch (it.type) {
    case "text":
      return typeof it.text === "string" ? compactJson(it.text) : "";
    case "image":
      return `[Bild (${str(it.mimeType) || "okänt format"}, ${sizeOf(it.data)}) – bilder visas inte för modellen ännu.]`;
    case "audio":
      return `[Ljud (${str(it.mimeType) || "okänt format"}, ${sizeOf(it.data)}) – ljud visas inte för modellen ännu.]`;
    case "resource_link":
      return `[Resurslänk: ${str(it.name) || str(it.uri)}${it.uri ? ` (${str(it.uri)})` : ""} – resurser hämtas inte ännu.]`;
    case "resource": {
      const res = (it.resource ?? {}) as Record<string, unknown>;
      const kind = typeof res.text === "string" ? "text" : "binär";
      return `[Inbäddad resurs: ${str(res.uri)} (${str(res.mimeType) || kind}) – resurser visas inte ännu.]`;
    }
    default:
      return `[Innehåll av typen ${str(it.type) || "okänd"} visas inte.]`;
  }
}

function str(v: unknown): string {
  return typeof v === "string" ? v.slice(0, 300) : "";
}

function sizeOf(data: unknown): string {
  if (typeof data !== "string") return "okänd storlek";
  const bytes = Math.floor((data.length * 3) / 4);
  return bytes > 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} byte`;
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return "(ogiltigt strukturerat innehåll)";
  }
}

/**
 * A JSON object or array with its indentation and line breaks removed; anything else unchanged.
 * Only whitespace between tokens goes: strings, numbers (no float rounding), key order and escapes
 * stay exactly as the server wrote them.
 */
export function compactJson(text: string): string {
  const head = text.trimStart()[0];
  if (head !== "{" && head !== "[") return text;
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  let out = "";
  let inString = false;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++; // backslash: skip the escaped character
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) {
      inString = true;
    } else if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) {
      out += text.slice(from, i);
      from = i + 1;
    }
  }
  return out + text.slice(from);
}

/** The note tells the model the result is incomplete and how to get all of it. */
export function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  return (
    `${text.slice(0, max)}\n\n[Avkortat: ${text.length - max} tecken till visas inte, så resultatet är ofullständigt. ` +
    "Behöver du resten: anropa verktyget igen och be om mindre i taget (färre rader, en snävare sökning eller ett filter).]"
  );
}
