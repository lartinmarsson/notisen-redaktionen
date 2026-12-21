import { formatToolResult } from "./result.js";

const publicId = /^images\/editorial\/[\w-]{1,160}$/;
const cloudinary = /^https:\/\/res\.cloudinary\.com\/notisen\/image\/upload\/(?:v\d+\/)?(images\/editorial\/[\w-]{1,160})(?:\.jpe?g)?$/;

/** Bildnotisen returns a Swedish message for humans and a separate MCP
 * structuredContent.image. Older servers sent JSON in the text instead.
 * Never infer a successful upload from prose or accept contradictory IDs. */
export function bildReceipt(raw: unknown) {
  const formatted = formatToolResult(raw, 80_000);
  if (formatted.isError || formatted.empty) throw Error("Upload failed");
  const result = raw as { structuredContent?: unknown; content?: unknown };
  const ids = new Set<string>();
  let url: string | undefined;
  let imageId: string | undefined;
  function read(data: unknown) {
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid receipt");
    const obj = data as Record<string, unknown>;
    for (const value of [obj, obj.image, obj.data, obj.result]) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      if (item.error || item.success === false || item.ok === false) throw Error("Upload failed");
      for (const id of [item.public_id, item.publicId]) {
        if (id == null) continue;
        if (typeof id !== "string" || !publicId.test(id)) throw Error("Invalid image");
        ids.add(id);
      }
      for (const link of [item.secure_url, item.url, item.image_url, item.secureUrl]) {
        if (typeof link !== "string") continue;
        const match = cloudinary.exec(link);
        if (match) {
          ids.add(match[1]!);
          url = link;
        }
      }
      if (typeof item.id === "string" && /^[\da-f-]{36}$/i.test(item.id)) imageId = item.id;
    }
  }
  if (result.structuredContent != null) {
    read(result.structuredContent);
    if (ids.size !== 1) throw Error("Missing or ambiguous structured image");
    if (Array.isArray(result.content) && result.content.length) {
      if (formatted.text.startsWith("{")) read(JSON.parse(formatted.text));
      // The display URL may corroborate the receipt, never establish it.
      for (const line of formatted.text.split("\n")) {
        const match = cloudinary.exec(line.replace(/^URL:\s*/, "").trim());
        if (match) ids.add(match[1]!);
      }
    }
  } else {
    read(JSON.parse(formatted.text));
  }
  if (ids.size !== 1) throw Error("Missing or ambiguous image");
  return { public_id: [...ids][0]!, url, id: imageId };
}
