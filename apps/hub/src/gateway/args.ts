import { z } from "zod";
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
  tool: Pick<RegisteredTool, "schema">,
  args: unknown,
): { ok: true; data: Record<string, unknown> } | { ok: false; fields: FieldError[] } {
  const parsed = tool.schema.safeParse(args, { error: swedish.localeError });
  if (parsed.success) return { ok: true, data: parsed.data as Record<string, unknown> };
  return { ok: false, fields: parsed.error.issues.map((i) => ({ path: toPointer(i.path), message: i.message })) };
}

/** "to: Obligatoriskt fält saknas.; (hela objektet): …" — for the model and for log lines. */
export function describeFieldErrors(fields: FieldError[]): string {
  return fields.map((f) => `${f.path ? f.path.slice(1).replace(/\//g, ".") : "(rot)"}: ${f.message}`).join("; ");
}
