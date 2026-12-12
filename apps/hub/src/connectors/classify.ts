import type { ActionCategory, ConnectorAccess, ToolClass } from "@redaktionen/shared";
import { sha256 } from "../lib/crypto.js";
import { isForbidden } from "../gateway/rules.js";

/**
 * Everything an MCP server says about its tools is untrusted input: names, descriptions,
 * schemas and annotations. This module cleans it and turns annotations into a *suggestion*.
 */

// C0/C1 control characters except tab and newline, plus bidi overrides and zero-width chars.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩﻿]/g;

export function stripControl(text: string): string {
  return text.replace(CONTROL, "");
}

export function cleanText(text: unknown, max: number): string {
  const s = stripControl(typeof text === "string" ? text : "").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Provider limit on function names (OpenAI and compatible APIs): ^[a-zA-Z0-9_-]{1,64}$. */
export const MAX_MODEL_TOOL_NAME = 64;
export const NAMESPACE_SEPARATOR = "__";

/** "Fortnox Bokföring" → "fortnoxbokforing" (2–16 chars). */
export function slugFromName(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/^[0-9]+/, "");
  const slug = base.slice(0, 16);
  return slug.length >= 2 ? slug : `app${slug}`.slice(0, 16);
}

/**
 * Model-facing name `<slug>__<tool>`: only [a-zA-Z0-9_-], at most 64 characters. Long or
 * colliding names get a short hash suffix so they stay unique and stable.
 */
export function modelToolName(slug: string, toolName: string, taken: Set<string>): string {
  const cleaned = toolName.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_{2,}/g, "_") || "tool";
  const prefix = `${slug}${NAMESPACE_SEPARATOR}`;
  let name = prefix + cleaned;
  if (name.length > MAX_MODEL_TOOL_NAME || taken.has(name) || cleaned !== toolName) {
    const hash = sha256(toolName).slice(0, 6);
    const room = MAX_MODEL_TOOL_NAME - prefix.length - hash.length - 1;
    name = `${prefix}${cleaned.slice(0, room)}_${hash}`;
  }
  // Last resort against a collision of truncated names.
  let i = 2;
  const base = name;
  while (taken.has(name)) name = `${base.slice(0, MAX_MODEL_TOOL_NAME - 3)}_${i++}`;
  return name;
}

export interface ToolAnnotationsLike {
  readOnlyHint?: unknown;
  destructiveHint?: unknown;
  openWorldHint?: unknown;
  idempotentHint?: unknown;
  title?: unknown;
}

/**
 * Tools of well-known servers whose class we know from the provider's documentation, whatever
 * their annotations say. Slack's MCP server (mcp.slack.com): searching and reading is read;
 * sending, scheduling, drafts, canvases, reactions and new conversations act as the person.
 */
const KNOWN_TOOLS: Record<string, ToolClass> = {
  slack_search_public: "read",
  slack_search_public_and_private: "read",
  slack_search_channels: "read",
  slack_search_users: "read",
  slack_search_emojis: "read",
  slack_read_channel: "read",
  slack_read_thread: "read",
  slack_read_canvas: "read",
  slack_read_file: "read",
  slack_read_user_profile: "read",
  slack_list_channel_members: "read",
  slack_get_reactions: "read",
  slack_send_message: "write",
  slack_send_message_draft: "write",
  slack_schedule_message: "write",
  slack_create_canvas: "write",
  slack_update_canvas: "write",
  slack_create_conversation: "write",
  slack_add_reaction: "write",
};

/**
 * The suggestion before an admin's review: a known tool (above) by name; otherwise the
 * server's annotations: readOnlyHint true → read. Every write gets `send_external` (it leaves
 * our system, so it asks first), and `delete` when destructiveHint is true.
 */
export function suggestFromAnnotations(
  a: ToolAnnotationsLike,
  name?: string,
): { toolClass: ToolClass; categories: ActionCategory[] } {
  const known = name ? KNOWN_TOOLS[name] : undefined;
  if (known === "read" && a.destructiveHint !== true) return { toolClass: "read", categories: [] };
  if (!known && a.readOnlyHint === true) return { toolClass: "read", categories: [] };
  const categories: ActionCategory[] = ["send_external"];
  if (a.destructiveHint === true) categories.push("delete");
  return { toolClass: "write", categories };
}

/** Until an admin has reviewed a tool, it is write + send_external whatever the server claims. */
export function effectiveClassification(row: {
  reviewed: boolean;
  toolClass: ToolClass;
  categories: ActionCategory[];
}): { toolClass: ToolClass; categories: ActionCategory[] } {
  if (row.reviewed) return { toolClass: row.toolClass, categories: row.categories };
  // Never-allowed mappings an admin made still apply before review.
  const forbidden = row.categories.filter((c) => isForbidden([c]));
  return { toolClass: "write", categories: unique(["send_external", ...row.categories.filter((c) => c === "delete"), ...forbidden]) };
}

export function accessAllows(access: ConnectorAccess, toolClass: ToolClass): boolean {
  if (access === "read_write") return true;
  if (access === "read") return toolClass === "read";
  return false;
}

/** Hash of what a tool *does* as far as we can tell: a change drops its review. */
export function toolContentHash(t: { description: string; inputSchema: unknown; annotations: unknown }): string {
  return sha256(JSON.stringify([t.description, canonical(t.inputSchema), canonical(t.annotations)]));
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** Strips control characters from every string in a JSON value (keys included). */
export function cleanJson(v: unknown, depth = 0): unknown {
  if (depth > 40) return null;
  if (typeof v === "string") return stripControl(v);
  if (Array.isArray(v)) return v.map((x) => cleanJson(x, depth + 1));
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [stripControl(k), cleanJson(x, depth + 1)]),
    );
  }
  return v;
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}
