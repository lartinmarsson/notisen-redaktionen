import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

/**
 * V-06: run a bot's JavaScript in QuickJS (WASM) inside a worker thread. The guest has no Node,
 * no network and no host objects: only console.log, `files` (the owner's workspace, same path
 * rules and limits as the workspace tools) and `csv`. Time is limited twice: QuickJS's interrupt
 * handler stops the script at the deadline, and the worker is terminated if it does not answer
 * shortly after. Memory is QuickJS's own limit.
 */

export interface CodeLimits {
  timeoutMs: number;
  memoryBytes: number;
  maxOutputBytes: number;
  /** Per file read (read_file's limit). */
  maxReadBytes: number;
  /** Per file written (write_file's limit). */
  maxWriteChars: number;
  /** Bytes still free in the owner's workspace (WORKSPACE_MAX_TOTAL_BYTES) when the run starts. */
  workspaceFreeBytes: number;
}

export interface CodeResult {
  ok: boolean;
  /** Set when !ok. */
  kind?: "error" | "timeout" | "memory";
  message?: string;
  line?: number | null;
  logs: string;
  /** Output was cut at maxOutputBytes. */
  truncated: boolean;
  /** The last expression's value as text (absent when undefined). */
  value?: string;
  /** Workspace paths written ("/workspace/…"). */
  written: string[];
  /** A files.write did not fit in the workspace's total limit (also when the code caught the error). */
  workspaceFull: boolean;
  /** A workspace file was read (the result is outside content). */
  readFiles: boolean;
  ms: number;
}

const QUICKJS_PATH = createRequire(import.meta.url).resolve("quickjs-emscripten");

/** Time the worker gets after the deadline to answer before it is terminated. */
const GRACE_MS = 3000;

/** The guest's library: evaluated before the code, in its own file, so line numbers match. */
const PRELUDE = String.raw`
(() => {
  const hostLog = __host_log, hostList = __host_list, hostRead = __host_read, hostWrite = __host_write;
  delete globalThis.__host_log; delete globalThis.__host_list; delete globalThis.__host_read; delete globalThis.__host_write;
  // Binary buffers are allocated outside QuickJS's memory limit: the guest gets none.
  for (const name of ["ArrayBuffer", "SharedArrayBuffer", "DataView", "Atomics", "Int8Array", "Uint8Array", "Uint8ClampedArray",
    "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
    "WeakRef", "FinalizationRegistry"]) delete globalThis[name];
  const fmt = (v) => {
    if (typeof v === "string") return v;
    if (v === undefined) return "undefined";
    if (typeof v === "function") return "[funktion]";
    try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch { return String(v); }
  };
  const log = (...a) => { hostLog(a.map(fmt).join(" ")); };
  globalThis.console = Object.freeze({ log, info: log, warn: log, error: log });
  globalThis.files = Object.freeze({
    list: (path) => JSON.parse(hostList(path === undefined ? "" : String(path))),
    read: (path) => hostRead(String(path)),
    write: (path, text) => hostWrite(String(path), String(text)),
  });
  const parse = (text, opts) => {
    const sep = (opts && opts.separator) || ",";
    const rows = []; let row = []; let cell = ""; let quoted = false; let i = 0;
    text = String(text);
    if (text.charCodeAt(0) === 0xfeff) i = 1;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === sep) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    if (!(opts && opts.header)) return rows;
    const head = rows.shift() || [];
    return rows.map((r) => Object.fromEntries(head.map((h, j) => [h, r[j] === undefined ? "" : r[j]])));
  };
  const stringify = (rows, opts) => {
    const sep = (opts && opts.separator) || ",";
    const esc = (v) => {
      const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
      return s.includes(sep) || s.includes('"') || s.includes("\n") || s.includes("\r") ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    rows = Array.from(rows || []);
    if (rows.length && !Array.isArray(rows[0])) {
      const head = (opts && opts.columns) || Object.keys(rows[0]);
      rows = [head, ...rows.map((r) => head.map((h) => r[h]))];
    }
    return rows.map((r) => Array.from(r).map(esc).join(sep)).join("\n") + (rows.length ? "\n" : "");
  };
  globalThis.csv = Object.freeze({ parse, stringify });
})();
`;

/** The worker (CommonJS, evaluated): QuickJS and the workspace's file rules, synchronous. */
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");
const q = require(workerData.quickjsPath);
const { root, source, prelude, limits } = workerData;

let logs = ""; let logBytes = 0; let truncated = false;
const written = []; let readFiles = false; let workspaceFull = false; let free = limits.workspaceFreeBytes;

function addOutput(text) {
  if (truncated) return;
  const bytes = Buffer.byteLength(text);
  if (logBytes + bytes > limits.maxOutputBytes) {
    const room = Math.max(0, limits.maxOutputBytes - logBytes);
    logs += Buffer.from(text).subarray(0, room).toString("utf8").replace(/�+$/, "");
    logBytes = limits.maxOutputBytes; truncated = true; return;
  }
  logs += text; logBytes += bytes;
}

function outside() { return new Error("Sökvägen ligger utanför arbetsytan och nekas."); }
// The same rules as the workspace tools (resolveInWorkspace), synchronously.
function resolve(input) {
  if (input.includes("\0")) throw outside();
  let rel = input.trim().replace(/\\/g, "/");
  if (rel === "/workspace" || rel.startsWith("/workspace/")) rel = rel.slice("/workspace".length);
  else if (path.posix.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw outside();
  rel = rel.replace(/^\/+/, "");
  const resolved = path.resolve(root, rel);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw outside();
  let probe = resolved;
  for (;;) {
    let real = null;
    try { real = fs.realpathSync(probe); } catch {}
    if (real !== null) { if (real !== root && !real.startsWith(root + path.sep)) throw outside(); break; }
    const parent = path.dirname(probe);
    if (parent === probe) throw outside();
    probe = parent;
  }
  return resolved;
}
const display = (p) => { const r = path.relative(root, p).split(path.sep).join("/"); return r ? "/workspace/" + r : "/workspace"; };

(async () => {
  const QuickJS = await q.getQuickJS();
  const rt = QuickJS.newRuntime();
  rt.setMemoryLimit(limits.memoryBytes);
  rt.setMaxStackSize(1024 * 1024);
  const vm = rt.newContext();
  const fn = (name, impl) => { const h = vm.newFunction(name, impl); vm.setProp(vm.global, name, h); h.dispose(); };
  fn("__host_log", (t) => { addOutput(vm.getString(t) + "\n"); });
  fn("__host_list", (p) => {
    const dir = resolve(vm.getString(p));
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new Error("Mappen " + display(dir) + " finns inte."); }
    const out = names.sort((a, b) => a.name.localeCompare(b.name, "sv")).map((e) => {
      const full = path.join(dir, e.name);
      const isDir = e.isDirectory();
      return { name: e.name, path: display(full), isDir, size: isDir ? 0 : fs.statSync(full).size };
    });
    return vm.newString(JSON.stringify(out));
  });
  fn("__host_read", (p) => {
    const file = resolve(vm.getString(p));
    let s = null; try { s = fs.statSync(file); } catch {}
    if (!s || !s.isFile()) throw new Error("Filen " + display(file) + " finns inte.");
    if (s.size > limits.maxReadBytes) throw new Error("Filen är för stor att läsa (" + s.size + " byte, max " + limits.maxReadBytes + ").");
    readFiles = true;
    return vm.newString(fs.readFileSync(file, "utf8"));
  });
  fn("__host_write", (p, t) => {
    const input = vm.getString(p);
    const text = vm.getString(t);
    if (text.length > limits.maxWriteChars) throw new Error("Texten är för lång att skriva (max " + limits.maxWriteChars + " tecken).");
    const file = resolve(input);
    if (file === root) throw new Error("Ange ett filnamn.");
    let s = null; try { s = fs.statSync(file); } catch {}
    if (s && s.isDirectory()) throw new Error("Det finns redan en mapp med det namnet.");
    const bytes = Buffer.byteLength(text, "utf8");
    const grows = bytes - (s && s.isFile() ? s.size : 0);
    if (grows > free) {
      workspaceFull = true;
      throw new Error("Arbetsytan är full: " + bytes + " byte till får inte plats (" + free + " byte kvar av gränsen för alla dina bots). Inget skrevs.");
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    resolve(input); // again, now that the folders exist
    fs.writeFileSync(file, text, "utf8");
    free -= grows;
    if (!written.includes(display(file))) written.push(display(file));
    return vm.newString(display(file));
  });
  const pre = vm.evalCode(prelude, "bibliotek.js");
  if (pre.error) { const e = vm.dump(pre.error); pre.error.dispose(); throw new Error("prelude: " + (e && e.message)); }
  pre.value.dispose();

  const started = Date.now();
  // Backstop for the memory limit: the WASM heap may not grow much past it (checked as the script runs).
  const memory = QuickJS.getWasmMemory();
  const ceiling = memory.buffer.byteLength + limits.memoryBytes + 16 * 1024 * 1024;
  let overMemory = false;
  rt.setInterruptHandler(() => {
    if (memory.buffer.byteLength > ceiling) { overMemory = true; return true; }
    return Date.now() > started + limits.timeoutMs;
  });
  const r = vm.evalCode(source, "kod.js");
  const ms = Date.now() - started;
  const base = { logs, truncated, written, readFiles, workspaceFull, ms };
  if (r.error) {
    let e; try { e = vm.dump(r.error); } catch { e = { message: "okänt fel" }; }
    r.error.dispose();
    const message = e && typeof e === "object" ? (e.name && e.name !== "Error" ? e.name + ": " : "") + (e.message ?? String(e)) : String(e);
    const m = e && typeof e.stack === "string" ? /kod\.js:(\d+)/.exec(e.stack) : null;
    const kind = overMemory ? "memory"
      : e && e.name === "InternalError" && e.message === "interrupted" ? "timeout"
      : e && e.name === "InternalError" && /out of memory/.test(e.message || "") ? "memory"
      : "error";
    parentPort.postMessage({ ...base, logs, truncated, ok: false, kind, message, line: m ? Number(m[1]) : null });
  } else {
    let v; try { v = vm.dump(r.value); } catch { v = undefined; }
    r.value.dispose();
    let value;
    if (v !== undefined) {
      try { value = typeof v === "string" ? v : JSON.stringify(v, null, 2); } catch { value = String(v); }
      if (value !== undefined) {
        const room = Math.max(0, limits.maxOutputBytes - logBytes);
        if (Buffer.byteLength(value) > room) { value = Buffer.from(value).subarray(0, room).toString("utf8").replace(/�+$/, ""); truncated = true; }
      }
    }
    parentPort.postMessage({ ...base, truncated, ok: true, ...(value !== undefined ? { value } : {}) });
  }
  try { vm.dispose(); rt.dispose(); } catch {}
})().catch((err) => {
  parentPort.postMessage({ ok: false, kind: "error", message: String(err && err.message || err), line: null, logs, truncated, written, readFiles, workspaceFull, ms: 0 });
});
`;

export function runCode(source: string, root: string, limits: CodeLimits, signal?: AbortSignal): Promise<CodeResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { quickjsPath: QUICKJS_PATH, root, source, prelude: PRELUDE, limits },
      // The guest's memory is QuickJS's limit; this caps the worker's own JS heap.
      resourceLimits: { maxOldGenerationSizeMb: 256 },
      stdout: true,
      stderr: true,
    });
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(
      () =>
        done(() =>
          resolve({
            ok: false,
            kind: "timeout",
            message: "Tiden tog slut.",
            line: null,
            logs: "",
            truncated: false,
            written: [],
            readFiles: false,
            workspaceFull: false,
            ms: limits.timeoutMs,
          }),
        ),
      limits.timeoutMs + GRACE_MS,
    );
    const onAbort = () => done(() => reject(signal!.reason ?? new Error("aborted")));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (m: CodeResult) => done(() => resolve(m)));
    worker.once("error", (err) =>
      done(() =>
        resolve({
          ok: false,
          kind: /memory/i.test(err.message) ? "memory" : "error",
          message: err.message,
          line: null,
          logs: "",
          truncated: false,
          written: [],
          readFiles: false,
          workspaceFull: false,
          ms: 0,
        }),
      ),
    );
    worker.once("exit", () =>
      done(() =>
        resolve({
          ok: false,
          kind: "error",
          message: "Körningen avbröts.",
          line: null,
          logs: "",
          truncated: false,
          written: [],
          readFiles: false,
          workspaceFull: false,
          ms: 0,
        }),
      ),
    );
  });
}
