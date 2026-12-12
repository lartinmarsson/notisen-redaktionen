import { z } from "zod";
import { IdSchema, JsonObjectSchema } from "./common.js";

export const ToolClassSchema = z.enum(["read", "write"]);
export type ToolClass = z.infer<typeof ToolClassSchema>;

export const ActionCategorySchema = z.enum([
  "send_external",
  "pay_or_book",
  "sign",
  "delete",
  "move_money",
  "change_security",
  "trade_securities",
]);
export type ActionCategory = z.infer<typeof ActionCategorySchema>;

/** Categories that need approval by default. */
export const APPROVAL_CATEGORIES: readonly ActionCategory[] = [
  "send_external",
  "pay_or_book",
  "sign",
  "delete",
];

/** Categories that are refused unconditionally (G-06). No rule or approval can enable them. */
export const FORBIDDEN_CATEGORIES: readonly ActionCategory[] = [
  "move_money",
  "change_security",
  "trade_securities",
];

/**
 * allow_within ("Tillåt inom gränser"): runs without a card while every limit (BotTool.limits) holds,
 * otherwise asks with the broken limit on the card. Only for writes that at most send something:
 * never delete, pay/book, sign, G-06, an always-asking tool or an app tool no admin has reviewed.
 */
export const ToolRuleSchema = z.enum(["allow", "ask", "ask_once_per_run", "block", "allow_within"]);
export type ToolRule = z.infer<typeof ToolRuleSchema>;

/** At most this many limits per bot and tool. */
export const MAX_TOOL_LIMITS = 5;

/** An argument name, with dots for nested fields ("kund.land"). */
const LimitArgSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^.\s]+(\.[^.\s]+)*$/, "Ange argumentets namn, med punkt för nästlade fält");

/**
 * One limit on a tool's arguments. max/min: the argument is a number (also "4 500 kr" or "10%").
 * one_of: the text is one of the values. not_contains: the text contains none of the words.
 * ends_with: every address (a list, or comma separated) ends with one of the values.
 * A missing argument, or a number that cannot be read, is outside the limit.
 */
export const ToolLimitSchema = z.union([
  z.object({ arg: LimitArgSchema, op: z.enum(["max", "min"]), value: z.number().finite() }),
  z.object({
    arg: LimitArgSchema,
    op: z.enum(["one_of", "not_contains", "ends_with"]),
    values: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  }),
]);
export type ToolLimit = z.infer<typeof ToolLimitSchema>;
export type ToolLimitOp = ToolLimit["op"];

export const ToolLimitsSchema = z.array(ToolLimitSchema).max(MAX_TOOL_LIMITS, `Högst ${MAX_TOOL_LIMITS} gränser per verktyg`);

/** A limit in plain Swedish: "rabatt ≤ 10", "till slutar på @notisen.se". */
export function limitText(limit: ToolLimit): string {
  switch (limit.op) {
    case "max":
      return `${limit.arg} ≤ ${limit.value}`;
    case "min":
      return `${limit.arg} ≥ ${limit.value}`;
    case "one_of":
      return `${limit.arg} är ${limit.values.length === 1 ? "" : "en av "}${limit.values.join(", ")}`;
    case "not_contains":
      return `${limit.arg} innehåller inte ${limit.values.join(", ")}`;
    case "ends_with":
      return `${limit.arg} slutar på ${limit.values.join(" eller ")}`;
  }
}

export const BotToolSchema = z.object({
  name: z.string(),
  /** The server's display title for a connector tool, if it gives one; null otherwise. */
  title: z.string().nullable(),
  /**
   * Description of what the tool does. For connector tools this is the server's text as is;
   * the model also sees the connector's name in front of it.
   */
  description: z.string(),
  toolClass: ToolClassSchema,
  categories: z.array(ActionCategorySchema),
  /** JSON schema of the arguments. */
  parameters: JsonObjectSchema,
  enabled: z.boolean(),
  rule: ToolRuleSchema,
  /** True when the rule is the default (no rule stored for this bot+tool). */
  isDefaultRule: z.boolean(),
  /** True for never-allowed categories: the tool is refused whatever the rule says. */
  forbidden: z.boolean(),
  /** Set for tools from a connector (MCP server); null for built-in tools. */
  connectorId: IdSchema.nullable(),
  connectorName: z.string().nullable(),
  /**
   * False for a connector tool no admin has reviewed yet: it is then handled as
   * write + send_external (always asks), whatever the server claims. Always true for built-ins.
   */
  reviewed: z.boolean(),
  /**
   * True when the model is offered the tool right now: enabled, not blocked, not forbidden
   * and, for a connector tool, the connector is on, the tool still exists, the owner has
   * connected an account and the bot's access covers it (under `read` only reviewed read tools).
   */
  offered: z.boolean(),
  /**
   * M6 step C: why the tool is not available to the bot right now, in Swedish, when the owner can change it
   * (today: the browser is turned off for the bot). null otherwise. Missing in older hubs.
   */
  unavailableReason: z.string().nullable().optional(),
  /**
   * The rules the owner may choose for this tool (milestone 5). Browser click/type/key: only
   * "ask" and "block" – allowing is only per site (a site rule), never for the whole tool.
   * Missing in older hubs: all four.
   */
  allowedRules: z.array(ToolRuleSchema).optional(),
  /** The limits under rule allow_within (empty otherwise). Missing in older hubs. */
  limits: ToolLimitsSchema.optional(),
  /**
   * M7 step B: a connector tool search_tools can find (offered and reviewed; a tool changed since review
   * is not found until an admin has reviewed it again). Missing for built-in tools and in older hubs.
   */
  searchable: z.boolean().optional(),
});
export type BotTool = z.infer<typeof BotToolSchema>;

/** PUT /bots/:id/tools/:tool */
export const UpdateToolRuleRequestSchema = z
  .object({ enabled: z.boolean().optional(), rule: ToolRuleSchema.optional(), limits: ToolLimitsSchema.optional() })
  .refine((v) => v.enabled !== undefined || v.rule !== undefined, "Ange enabled eller rule")
  .refine((v) => v.rule !== "allow_within" || (v.limits?.length ?? 0) > 0, {
    message: "Ange minst en gräns för Tillåt inom gränser",
    path: ["limits"],
  })
  .refine((v) => v.limits === undefined || v.rule === "allow_within", {
    message: "Gränser gäller bara regeln Tillåt inom gränser",
    path: ["limits"],
  });
export type UpdateToolRuleRequest = z.infer<typeof UpdateToolRuleRequestSchema>;
export const BotToolResponseSchema = z.object({ tool: BotToolSchema });
export type BotToolResponse = z.infer<typeof BotToolResponseSchema>;
