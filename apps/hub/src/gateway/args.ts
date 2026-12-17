import { z } from "zod";
import { sourcesOnly, sourceRule } from "./article-sources.js";
import type { RegisteredTool } from "./types.js";

/**
 * Validates tool arguments with Swedish messages and machine-readable field paths (JSON
 * pointers). Built-in tools use zod's Swedish locale; connector tools add their own Swedish
 * issues from the server's JSON schema (connectors/validation.ts).
 */

export interface FieldError {
  /** JSON pointer: "" for the whole object, "/to", "/items/0/name". */
  path: string;
  message: string;
}

const swedish = z.locales.sv();

export function toPointer(path: readonly PropertyKey[]): string {
  return path.map((p) => `/${String(p).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

export function validateToolArgs(
  tool: Pick<RegisteredTool, "schema" | "connector"> & { name?: string },
  args: unknown,
): { ok: true; data: Record<string, unknown> } | { ok: false; fields: FieldError[] } {
  const parsed = tool.schema.safeParse(args, { error: swedish.localeError });
  if (parsed.success) {
    const data = parsed.data as Record<string, unknown>;
    if (tool.name === "riks__set_front_page" && tool.connector) {
      if (data.top === true && data.breaking === true)
        return {ok:false,fields:[{path:"/breaking",message:"Välj antingen Just nu eller huvudnyhet. De får aldrig visas för samma artikel."}]};
      if (data.top === true) return {ok:true,data:{...data,breaking:false}};
      if (data.breaking === true) return {ok:true,data:{...data,top:false}};
    }
    const op = tool.connector?.editorial;
    if (op === "riks.draft" || op === "riks.update") {
      const clean = sourcesOnly(data);
      if (!clean || (Array.isArray(data.sources) && !data.sources.length))
        return { ok: false, fields: [{ path: "/sources", message: sourceRule + " Flytta unika länkar till källfältet och bevara all övrig text." }] };
      if (clean !== data) return validateToolArgs({ schema: tool.schema }, clean);
    }
    return { ok: true, data };
  }
  return { ok: false, fields: parsed.error.issues.map((i) => ({ path: toPointer(i.path), message: i.message })) };
}

/** "to: Obligatoriskt fält saknas.; (hela objektet): …" — for the model and for log lines. */
export function describeFieldErrors(fields: FieldError[]): string {
  return fields.map((f) => `${f.path ? f.path.slice(1).replace(/\//g, ".") : "(rot)"}: ${f.message}`).join("; ");
}
