import {
  APPROVAL_CATEGORIES,
  FORBIDDEN_CATEGORIES,
  type ActionCategory,
  type ToolClass,
  type ToolRule,
} from "@redaktionen/shared";

/** G-06: never executed, whatever the rule or approval. */
export function isForbidden(categories: readonly ActionCategory[]): boolean {
  return categories.some((c) => FORBIDDEN_CATEGORIES.includes(c));
}

/** Defaults: read → allow; write with an approval category → ask; other writes → allow. */
export function defaultRule(toolClass: ToolClass, categories: readonly ActionCategory[]): ToolRule {
  if (toolClass === "read") return "allow";
  return categories.some((c) => APPROVAL_CATEGORIES.includes(c)) ? "ask" : "allow";
}
