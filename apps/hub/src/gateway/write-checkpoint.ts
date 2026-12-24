import type { ToolCallRow } from "../services/serialize.js";

// Keep the identity of an existing draft even when the response begins with
// a long article. Only retain an already visible, structured CMS identifier.
// Never interpolate the connector's message, an arbitrary tool name or URL.
export function writeCheckpoint(ref: ToolCallRow["editorial"] | undefined, owner: string, visible: string) {
  if (!ref || ref.ownerId !== owner || (ref.site !== "riks" && ref.site !== "hub") ||
      !["draft", "update", "publish"].includes(ref.action) ||
      !/^(?:[1-9]\d{0,14}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(ref.article) ||
      !new RegExp("(?:^|[^A-Za-z0-9_-])" + ref.article + "(?![A-Za-z0-9_-])").test(visible)) return;
  const action = ref.action === "draft" ? "Utkast" : ref.action === "publish" ? "Publiceringsanrop" : "Ändringsanrop";
  return action + " i " + (ref.site === "riks" ? "Notisen" : "HUB") + " fick svar för artikel " + ref.article + ".";
}
