import { mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { MessageFile, ToolCallCode } from "@redaktionen/shared";
import { z } from "zod";
import { runCode } from "../../code/runner.js";
import { defineTool, ToolError } from "../types.js";
import { formatBytes, workspaceUsage } from "../../files/quota.js";
import { MAX_READ_BYTES, MAX_WRITE_CHARS, workspaceRoot } from "./workspace.js";

const SHOW_CHARS = 20_000;

const kb = (n: number) => `${Math.round(n / 1024)} KB`;

/** The written files that still exist after the run, with their size (the code may have overwritten or removed one). */
async function writtenFiles(root: string, written: readonly string[]): Promise<MessageFile[]> {
  const out: MessageFile[] = [];
  for (const p of written) {
    const rel = p.replace(/^\/workspace\/?/, "");
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) continue;
    const s = await stat(abs).catch(() => null);
    if (s?.isFile()) out.push({ path: p, name: path.basename(abs), size: s.size });
  }
  return out;
}

/**
 * V-06: run JavaScript in a sandbox (QuickJS in a worker). The code sees only console.log, the
 * owner's workspace through `files` and a CSV helper: no network, no Node, no host objects.
 * Class write (it may write files), with write_file's default rule; a scan refuses it. Reading a
 * file makes the result outside content, as read_file does.
 */
export const runCodeTool = defineTool({
  name: "run_code",
  description:
    "Kör JavaScript i en sandlåda, för beräkningar och för att bearbeta filer i arbetsytan. Koden har bara: console.log; " +
    "files.list(mapp?) (lista: name, path, isDir, size), files.read(sökväg) (text), files.write(sökväg, text) (returnerar sökvägen); " +
    "csv.parse(text, {header?: boolean, separator?: string}) och csv.stringify(rader, {separator?, columns?}). " +
    "Ingen nätverksåtkomst, inga moduler (require/import), inget process, inga binära buffertar. Värdet av sista uttrycket returneras. " +
    "Tids- och minnesgräns gäller.",
  schema: z.object({ code: z.string().min(1).max(200_000).describe("JavaScript-koden som ska köras.") }),
  toolClass: "write",
  categories: [],
  statusLine: () => "Kör kod …",
  summarize: (a) => {
    const lines = a.code.split("\n").length;
    const shown = a.code.length > SHOW_CHARS ? `${a.code.slice(0, SHOW_CHARS)}\n… (${a.code.length - SHOW_CHARS} tecken till)` : a.code;
    return `Köra kod (${lines} ${lines === 1 ? "rad" : "rader"}) i sandlådan, med tillgång till arbetsytan:\n${shown}`;
  },
  async execute(args, ctx) {
    const limits = ctx.app.config.code;
    const bytes = Buffer.byteLength(args.code);
    if (bytes > limits.maxSourceBytes) {
      throw new ToolError(`Koden är för lång (${kb(bytes)}, max ${kb(limits.maxSourceBytes)}).`, { code: "code_failed" });
    }
    const dir = workspaceRoot(ctx.app.config.dataDir, ctx.ownerId);
    await mkdir(dir, { recursive: true });
    const root = await realpath(dir);
    const { maxTotalBytes } = ctx.app.config.workspace;
    const used = await workspaceUsage(ctx.app.config.dataDir, ctx.ownerId);
    const r = await runCode(
      args.code,
      root,
      {
        timeoutMs: limits.timeoutMs,
        memoryBytes: limits.memoryBytes,
        maxOutputBytes: limits.maxOutputBytes,
        maxReadBytes: MAX_READ_BYTES,
        maxWriteChars: MAX_WRITE_CHARS,
        workspaceFreeBytes: Math.max(0, maxTotalBytes - used),
      },
      ctx.signal,
    );
    const files = await writtenFiles(root, r.written);
    const result = (error: string | null, errorKind: ToolCallCode["errorKind"]): ToolCallCode => ({
      output: r.logs ?? "",
      truncated: r.truncated,
      value: r.ok && r.value !== undefined ? r.value : null,
      files,
      error,
      errorLine: error && !r.ok && r.kind !== "timeout" && r.kind !== "memory" ? (r.line ?? null) : null,
      errorKind,
      ms: Math.max(0, Math.round(r.ms)),
    });
    const parts: string[] = [];
    if (r.logs) parts.push(`Utskrift:\n${r.logs.replace(/\n$/, "")}`);
    if (r.truncated) parts.push(`[Utskriften kortades: högst ${kb(limits.maxOutputBytes)}.]`);
    if (r.written.length) parts.push(`Skrivna filer: ${r.written.join(", ")}`);
    if (r.workspaceFull) {
      // Also when the code caught the error: the run must know a file it meant to write is missing.
      const head = `Arbetsytan är full: en fil fick inte plats (gränsen är ${formatBytes(maxTotalBytes)} för alla dina bots tillsammans, ${formatBytes(used)} användes när koden startade). Radera filer i arbetsytan först.`;
      throw new ToolError([head, ...(r.ok ? [] : [`Koden gav ett fel: ${r.message ?? "okänt fel"}`]), ...parts].join("\n"), {
        code: "workspace_full",
        external: r.readFiles,
        codeResult: result(head, "workspace_full"),
      });
    }
    if (!r.ok) {
      const head =
        r.kind === "timeout"
          ? `Koden stoppades: tidsgränsen (${limits.timeoutMs / 1000} s) nåddes.`
          : r.kind === "memory"
            ? `Koden stoppades: minnesgränsen (${Math.round(limits.memoryBytes / (1024 * 1024))} MB) nåddes.`
            : `Koden gav ett fel${r.line ? ` på rad ${r.line}` : ""}: ${r.message ?? "okänt fel"}`;
      throw new ToolError([head, ...parts].join("\n"), {
        code: r.kind === "timeout" ? "code_timeout" : r.kind === "memory" ? "code_memory_limit" : "code_failed",
        external: r.readFiles,
        codeResult: result(head, r.kind === "timeout" ? "timeout" : r.kind === "memory" ? "memory" : "error"),
      });
    }
    parts.unshift(`Koden kördes (${r.ms} ms).`);
    if (r.value !== undefined) parts.push(`Värde:\n${r.value}`);
    return { text: parts.join("\n"), imageIds: [], external: r.readFiles, codeResult: result(null, null) };
  },
});
