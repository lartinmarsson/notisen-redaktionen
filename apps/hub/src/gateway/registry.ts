import { z } from "zod";
import type { RegisteredTool } from "./types.js";

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();

  constructor(tools: RegisteredTool[] = []) {
    for (const t of tools) this.register(t);
  }

  register(tool: RegisteredTool): void {
    if (this.tools.has(tool.name)) throw new Error(`Tool ${tool.name} is already registered`);
    this.tools.set(tool.name, tool);
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  all(): RegisteredTool[] {
    return [...this.tools.values()];
  }
}

export function jsonSchemaOf(tool: RegisteredTool): Record<string, unknown> {
  if (tool.jsonSchema) return tool.jsonSchema;
  const { $schema: _ignored, ...rest } = z.toJSONSchema(tool.schema, { io: "input" }) as Record<string, unknown>;
  return rest;
}

/** Keywords that only validate (the gateway checks the arguments with the tool's own schema anyway). */
const VALIDATION_ONLY = new Set(["pattern", "format", "minLength", "maxLength", "minItems", "maxItems"]);

function stripValidation(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripValidation);
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    // Inside "properties" the keys are argument names, never keywords.
    if (VALIDATION_ONLY.has(k) && typeof x !== "object") continue;
    if ((k === "minimum" && x === Number.MIN_SAFE_INTEGER) || (k === "maximum" && x === Number.MAX_SAFE_INTEGER)) continue;
    out[k] = stripValidation(x);
  }
  return out;
}

/**
 * M6 step C: the schema as the model is offered it. Built-in tools leave out validation-only keywords
 * (uuid and e-mail patterns, lengths) to keep the request small; the arguments are still validated in
 * full by the gateway. A connector's schema is sent as the server gave it.
 */
const builtins = new WeakMap<RegisteredTool["schema"], Record<string, unknown>>();

export function modelSchemaOf(tool: RegisteredTool): Record<string, unknown> {
  if (tool.jsonSchema || tool.connector) return jsonSchemaOf(tool);
  // Zod schemas are immutable. Never cache tool availability, rules or external MCP schemas.
  const cached = builtins.get(tool.schema);
  if (cached) return cached;
  const compact = stripValidation(jsonSchemaOf(tool)) as Record<string, unknown>;
  builtins.set(tool.schema, compact);
  return compact;
}
