import { copyFile, mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import { resolveInWorkspace, workspaceRoot } from "../gateway/tools/workspace.js";
import { ToolRefusal } from "../gateway/types.js";

/** Limits for files sent with a hand-over (S-07). */
export const HANDOFF_MAX_FILES = 10;
export const HANDOFF_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const HANDOFF_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
/** Folder in the recipient's workspace; one sub-folder per hand-over. */
export const HANDOFF_DIR = "överlämningar";

export class HandoffFileError extends Error {}

interface Checked {
  abs: string;
  name: string;
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

/** The hand-over's own folder in the recipient's workspace, as the model sees it. */
export function handoffFolder(exchangeId: string): string {
  return `/workspace/${HANDOFF_DIR}/${exchangeId.slice(0, 8)}`;
}

function stagingDir(dataDir: string, exchangeId: string): string {
  return path.join(dataDir, "handoffs", exchangeId);
}

/**
 * Checks the sender's paths: inside its owner's workspace, regular files, within the limits.
 * Returns the names they get in the recipient's folder (duplicates get a suffix).
 */
export async function checkHandoffFiles(dataDir: string, senderOwnerId: string, paths: string[]): Promise<Checked[]> {
  if (paths.length === 0) return [];
  if (paths.length > HANDOFF_MAX_FILES) {
    throw new HandoffFileError(`Högst ${HANDOFF_MAX_FILES} filer kan följa med en överlämning (du angav ${paths.length}).`);
  }
  const rootDir = workspaceRoot(dataDir, senderOwnerId);
  await mkdir(rootDir, { recursive: true });
  const root = await realpath(rootDir);
  const out: Checked[] = [];
  const used = new Set<string>();
  let total = 0;
  for (const p of paths) {
    let abs: string;
    try {
      abs = await resolveInWorkspace(root, p);
    } catch (err) {
      if (err instanceof ToolRefusal) throw new HandoffFileError(`${p}: sökvägen ligger utanför arbetsytan. Bara filer i /workspace kan följa med.`);
      throw err;
    }
    const info = await stat(abs).catch(() => null);
    if (!info) throw new HandoffFileError(`${p}: filen finns inte i arbetsytan.`);
    if (!info.isFile()) throw new HandoffFileError(`${p}: är inte en fil (mappar kan inte skickas med).`);
    if (info.size > HANDOFF_MAX_FILE_BYTES) {
      throw new HandoffFileError(`${p}: filen är större än ${mb(HANDOFF_MAX_FILE_BYTES)}.`);
    }
    total += info.size;
    if (total > HANDOFF_MAX_TOTAL_BYTES) {
      throw new HandoffFileError(`Filerna är tillsammans större än ${mb(HANDOFF_MAX_TOTAL_BYTES)}.`);
    }
    const base = path.basename(abs);
    const ext = path.extname(base);
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, base.length - ext.length)}-${i}${ext}`;
    used.add(name.toLowerCase());
    out.push({ abs, name });
  }
  return out;
}

/** Copies the checked files aside at once, so later edits in the sender's workspace do not change them. */
export async function stageHandoffFiles(dataDir: string, exchangeId: string, files: Checked[]): Promise<void> {
  if (files.length === 0) return;
  const dir = stagingDir(dataDir, exchangeId);
  await mkdir(dir, { recursive: true });
  for (const f of files) await copyFile(f.abs, path.join(dir, f.name));
}

/** Delivery: moves the staged files into the recipient's workspace. Returns nothing if there were none. */
export async function deliverHandoffFiles(dataDir: string, exchangeId: string, recipientOwnerId: string): Promise<void> {
  const src = stagingDir(dataDir, exchangeId);
  const names = await readdir(src).catch(() => [] as string[]);
  if (names.length === 0) return;
  const dest = path.join(workspaceRoot(dataDir, recipientOwnerId), HANDOFF_DIR, exchangeId.slice(0, 8));
  await mkdir(dest, { recursive: true });
  for (const n of names) await copyFile(path.join(src, n), path.join(dest, n));
  await discardHandoffFiles(dataDir, exchangeId);
}

/** A hand-over that will never be delivered (declined, expired, refused). */
export async function discardHandoffFiles(dataDir: string, exchangeId: string): Promise<void> {
  await rm(stagingDir(dataDir, exchangeId), { recursive: true, force: true });
}
