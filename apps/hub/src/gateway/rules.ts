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

/**
 * "Läsa och skriva utan att fråga" (bot_connectors.write_rule "allow"): the connector writes it lets
 * through without a card when the owner has stored no rule for the tool. Only a tool an admin has
 * reviewed (an unreviewed one's class is unknown), never a never-allowed one, and nothing that
 * deletes, pays, books or signs: send_external is the only category it covers.
 */
export function connectorWriteRuleCovers(tool: {
  toolClass: ToolClass;
  categories: readonly ActionCategory[];
  reviewed?: boolean;
}): boolean {
  return (
    tool.toolClass === "write" &&
    tool.reviewed === true &&
    !isForbidden(tool.categories) &&
    tool.categories.every((c) => c === "send_external")
  );
}

/**
 * Kör fritt (bots.autonomy "free") lets this tool run without a card: one that at most sends something.
 * Never delete, pay/book, sign or G-06. The caller also checks that the tool may be allowed at all
 * (ruleAllowed: an app tool no admin has reviewed may not) and that it does not ask by its own default.
 */
export function freeRunCovers(tool: { categories: readonly ActionCategory[] }): boolean {
  return !isForbidden(tool.categories) && tool.categories.every((c) => c === "send_external");
}

/** Defaults: read → allow; write with an approval category → ask; other writes → allow. */
export function defaultRule(toolClass: ToolClass, categories: readonly ActionCategory[]): ToolRule {
  if (toolClass === "read") return "allow";
  return categories.some((c) => APPROVAL_CATEGORIES.includes(c)) ? "ask" : "allow";
}
