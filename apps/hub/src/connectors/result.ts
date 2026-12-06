import { stripControl } from "./classify.js";

/**
 * Turns an MCP CallToolResult into text for the model. Text is kept (capped); images, audio
 * and resources become a short note — we do not pass binary content to models yet.
 */
export function formatToolResult(result: unknown, maxChars: number): { text: string; isError: boolean } {
  const r = (result ?? {}) as {
    content?: unknown;
    structuredContent?: unknown;
    isError?: unknown;
    toolResult?: unknown;
  };
  const parts: string[] = [];
  const content = Array.isArray(r.content) ? r.content : [];
  for (const item of content) parts.push(describeItem(item));
  if (parts.length === 0 && r.structuredContent !== undefined) parts.push(safeJson(r.structuredContent));
  if (parts.length === 0 && r.toolResult !== undefined) parts.push(typeof r.toolResult === "string" ? r.toolResult : safeJson(r.toolResult));
  const joined = stripControl(parts.join("\n\n")).trim() || "(Verktyget returnerade inget innehåll.)";
  return { text: cap(joined, maxChars), isError: r.isError === true };
}

function describeItem(item: unknown): string {
  const it = (item ?? {}) as Record<string, unknown>;
  switch (it.type) {
    case "text":
      return typeof it.text === "string" ? it.text : "";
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
    return JSON.stringify(v, null, 2);
  } catch {
    return "(ogiltigt strukturerat innehåll)";
  }
}

export function cap(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[Avkortat: ${text.length - max} tecken till visas inte.]`;
}
