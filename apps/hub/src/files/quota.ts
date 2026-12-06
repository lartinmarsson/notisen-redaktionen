import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { workspaceRoot } from "../gateway/tools/workspace.js";

/**
 * The total size limit of a person's workspace (WORKSPACE_MAX_TOTAL_BYTES, default 1 GB), shared by all their
 * bots. Checked before write_file, run_code's files.write, an upload and a hand-over's copy write anything.
 * Two writes at the very same moment can each pass the check alone (no lock): the limit can be passed by at
 * most one write's size.
 */

/** Bytes used by the person's workspace: every regular file under it (symlinks are not followed). */
export async function workspaceUsage(dataDir: string, userId: string): Promise<number> {
  return sizeOf(workspaceRoot(dataDir, userId));
}

async function sizeOf(dir: string): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await sizeOf(p);
    else if (e.isFile()) total += (await lstat(p).catch(() => null))?.size ?? 0;
  }
  return total;
}

/** "1 GB", "512 MB", "12 kB", "900 byte". */
export function formatBytes(n: number): string {
  const gb = 1024 ** 3;
  const mb = 1024 ** 2;
  if (n >= gb) return `${(n / gb).toFixed(n % gb === 0 ? 0 : 1).replace(".", ",")} GB`;
  if (n >= mb) return `${(n / mb).toFixed(n % mb === 0 ? 0 : 1).replace(".", ",")} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} kB`;
  return `${n} byte`;
}

/** The Swedish message when something does not fit. */
export function workspaceFullMessage(used: number, adding: number, limit: number): string {
  return (
    `Arbetsytan är full: ${formatBytes(used)} av ${formatBytes(limit)} används och ${formatBytes(adding)} till får inte plats. ` +
    "Gränsen gäller alla dina bots tillsammans. Radera filer i arbetsytan först."
  );
}

export interface RoomCheck {
  ok: boolean;
  used: number;
  limit: number;
  /** Bytes still free (never negative). */
  free: number;
}

/**
 * Whether `adding` more bytes fit. `replacing` is the size of a file the write overwrites (it is freed).
 */
export async function checkRoom(dataDir: string, userId: string, limit: number, adding: number, replacing = 0): Promise<RoomCheck> {
  const used = await workspaceUsage(dataDir, userId);
  const free = Math.max(0, limit - used);
  return { ok: adding - replacing <= free, used, limit, free };
}
