import { mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { MessageFile, WorkspaceEntry } from "@redaktionen/shared";
import { resolveInWorkspace, workspaceRoot } from "../gateway/tools/workspace.js";
import { ToolRefusal } from "../gateway/types.js";
import { badRequest } from "../lib/errors.js";

/**
 * V-07: the person's workspace seen from the API (upload, list, open) and from messages. The same
 * path rules as the bots' workspace tools: nothing outside /workspace, no symlinks out.
 */

export async function rootOf(dataDir: string, userId: string): Promise<string> {
  const root = workspaceRoot(dataDir, userId);
  await mkdir(root, { recursive: true });
  return realpath(root);
}

/** A path from a request, inside the workspace; refused as 400 otherwise. */
export async function resolveForApi(root: string, input: string): Promise<string> {
  try {
    return await resolveInWorkspace(root, input);
  } catch (err) {
    if (err instanceof ToolRefusal) throw badRequest(err.message);
    throw err;
  }
}

export function displayPath(root: string, abs: string): string {
  const rel = path.relative(root, abs).split(path.sep).join("/");
  return rel ? `/workspace/${rel}` : "/workspace";
}

export async function entryOf(root: string, abs: string): Promise<WorkspaceEntry> {
  const s = await stat(abs);
  return {
    path: displayPath(root, abs),
    name: path.basename(abs) || "workspace",
    isDir: s.isDirectory(),
    size: s.isDirectory() ? 0 : s.size,
    updatedAt: s.mtime.toISOString(),
  };
}

/** Files to attach to a message: each must be an existing file in the workspace. */
export async function attachments(dataDir: string, userId: string, paths: readonly string[]): Promise<MessageFile[]> {
  if (!paths.length) return [];
  const root = await rootOf(dataDir, userId);
  const out: MessageFile[] = [];
  for (const p of paths) {
    const abs = await resolveForApi(root, p);
    const s = await stat(abs).catch(() => null);
    if (!s || !s.isFile()) throw badRequest(`Filen ${p} finns inte i arbetsytan.`);
    const file = { path: displayPath(root, abs), name: path.basename(abs), size: s.size };
    if (!out.some((f) => f.path === file.path)) out.push(file);
  }
  return out;
}

const TYPES: Record<string, { mime: string; inline: boolean }> = {
  ".png": { mime: "image/png", inline: true },
  ".jpg": { mime: "image/jpeg", inline: true },
  ".jpeg": { mime: "image/jpeg", inline: true },
  ".gif": { mime: "image/gif", inline: true },
  ".webp": { mime: "image/webp", inline: true },
  ".pdf": { mime: "application/pdf", inline: true },
  ".txt": { mime: "text/plain; charset=utf-8", inline: true },
  ".csv": { mime: "text/plain; charset=utf-8", inline: true },
  ".md": { mime: "text/plain; charset=utf-8", inline: true },
  ".json": { mime: "text/plain; charset=utf-8", inline: true },
};

/**
 * How a file is served: known safe types may open inline (images, PDF, plain text – never HTML
 * or SVG, which could run script on the hub's origin); everything else downloads.
 */
export function servedAs(name: string): { mime: string; inline: boolean } {
  return TYPES[path.extname(name).toLowerCase()] ?? { mime: "application/octet-stream", inline: false };
}
