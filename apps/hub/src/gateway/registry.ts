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
