"use client";

import type { MessageFile } from "@redaktionen/shared";
import { Download, FileText, Image as ImageIcon, X } from "lucide-react";
import { Dialog as RDialog } from "radix-ui";
import { useEffect, useState } from "react";
import { workspaceFileUrl } from "@/lib/api";
import { formatBytes } from "@/lib/skills-queries";
import { IconButton } from "../ui/button";

/** What the viewer can show of a file; everything else downloads. Mirrors the hub's inline list. */
export type ViewKind = "image" | "pdf" | "text" | null;

export function viewKindOf(name: string): ViewKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (["txt", "csv", "md", "json"].includes(ext)) return "text";
  return null;
}

const TEXT_MAX = 512 * 1024;

// Decode across UTF-8 chunk boundaries. Stop as soon as the first extra
// character proves that the preview needs a truncation notice.
async function previewText(response: Response) {
  if (!response.body) return "";
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text;
      const room = TEXT_MAX - text.length;
      if (value.length > room) {
        void reader.cancel().catch(() => undefined);
        const preview = (text + value.slice(0, room)).replace(/[\uD800-\uDBFF]$/, "");
        return `${preview}\n\n… (filen är längre; ladda ner den för att se allt)`;
      }
      text += value;
    }
  } finally {
    reader.releaseLock();
  }
}

/** A text file as plain text, never as HTML. */
function TextBody({ path }: { path: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    fetch(workspaceFileUrl(path, true), { credentials: "same-origin", signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? "Filen finns inte längre i arbetsytan." : `Filen kunde inte hämtas (HTTP ${res.status}).`);
        const preview = await previewText(res);
        if (!signal.aborted) setText(preview);
      })
      .catch((err: unknown) => !signal.aborted && setError(err instanceof Error ? err.message : "Filen kunde inte hämtas."));
    return () => request.abort();
  }, [path]);
  if (error) return <p className="p-4 text-[13.5px] text-danger">{error}</p>;
  if (text === null) return <p className="p-4 text-[13.5px] text-text-3">Hämtar filen …</p>;
  return (
    <pre className="scroll-thin h-full overflow-auto p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="file-viewer-text">
      {text}
    </pre>
  );
}

/** Images, PDF and text inline (inline=1); a full-screen sheet on a phone. */
export function FileViewer({ file, onClose }: { file: MessageFile | null; onClose: () => void }) {
  const kind = file ? viewKindOf(file.name) : null;
  return (
    <RDialog.Root open={file !== null} onOpenChange={(o) => !o && onClose()}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <RDialog.Content
          className="fixed inset-0 z-50 flex flex-col bg-surface shadow-pop focus:outline-none sm:inset-6 sm:rounded-xl sm:border sm:border-line"
          data-testid="file-viewer"
          data-kind={kind ?? undefined}
        >
          {file && (
            <>
              <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
                <RDialog.Title className="min-w-0 flex-1 truncate text-[14.5px] font-semibold" data-testid="file-viewer-name">
                  {file.name}
                </RDialog.Title>
                <RDialog.Description className="hidden text-[12.5px] text-text-3 sm:block">{formatBytes(file.size)}</RDialog.Description>
                <a
                  href={workspaceFileUrl(file.path)}
                  download={file.name}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong px-2.5 text-[13.5px] font-medium hover:bg-surface-2"
                  data-testid="file-viewer-download"
                >
                  <Download className="size-3.5" aria-hidden />
                  Ladda ner
                </a>
                <RDialog.Close asChild>
                  <IconButton label="Stäng" data-testid="file-viewer-close">
                    <X className="size-4" aria-hidden />
                  </IconButton>
                </RDialog.Close>
              </div>
              <div className="min-h-0 flex-1 bg-surface-2">
                {kind === "image" && (
                  <div className="flex h-full items-center justify-center overflow-auto p-4">
                    {/* A workspace file, not a static asset: a plain img. */}
                    <img src={workspaceFileUrl(file.path, true)} alt={file.name} className="max-h-full max-w-full object-contain" data-testid="file-viewer-image" />
                  </div>
                )}
                {kind === "pdf" && (
                  // The hub serves it as application/pdf with CSP sandbox and nosniff: never as a page.
                  <iframe title={file.name} src={workspaceFileUrl(file.path, true)} className="size-full border-0" data-testid="file-viewer-pdf" />
                )}
                {kind === "text" && <TextBody path={file.path} />}
              </div>
            </>
          )}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/** One file: name and size. Opens in the viewer when it can be shown, else downloads. */
export function FileChip({ file, onView }: { file: MessageFile; onView: (f: MessageFile) => void }) {
  const kind = viewKindOf(file.name);
  const inner = (
    <>
      {kind === "image" ? <ImageIcon className="size-4 shrink-0 text-text-3" aria-hidden /> : <FileText className="size-4 shrink-0 text-text-3" aria-hidden />}
      <span className="min-w-0 truncate font-medium" data-testid="file-chip-name">
        {file.name}
      </span>
      <span className="tabular shrink-0 text-text-3" data-testid="file-chip-size">
        {formatBytes(file.size)}
      </span>
    </>
  );
  const cls =
    "inline-flex h-9 max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px] hover:border-line-strong hover:bg-surface-2";
  return kind ? (
    <button type="button" className={cls} onClick={() => onView(file)} title={`Öppna ${file.name}`} data-testid="file-chip" data-path={file.path}>
      {inner}
    </button>
  ) : (
    <a href={workspaceFileUrl(file.path)} download={file.name} className={cls} title={`Ladda ner ${file.name}`} data-testid="file-chip" data-path={file.path} data-download="true">
      {inner}
    </a>
  );
}

/** A picture shown small in the thread; opens in the viewer. Gone from the workspace: only its chip is left. */
function FileThumb({ file, onView }: { file: MessageFile; onView: (f: MessageFile) => void }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <button
      type="button"
      onClick={() => onView(file)}
      title={`Öppna ${file.name}`}
      className="block max-w-full overflow-hidden rounded-xl border border-line bg-surface-2 hover:border-line-strong"
      data-testid="file-thumb"
      data-path={file.path}
    >
      {/* A workspace file, not a static asset: a plain img. */}
      <img
        src={workspaceFileUrl(file.path, true)}
        alt={file.name}
        loading="lazy"
        decoding="async"
        className="block max-h-72 max-w-full object-contain sm:max-w-md"
        onError={() => setBroken(true)}
      />
    </button>
  );
}

/** A message's files (Message.files), with the viewer. Pictures are also shown small above the chips. */
export function FileChips({ files, className = "" }: { files: MessageFile[]; className?: string }) {
  const [viewing, setViewing] = useState<MessageFile | null>(null);
  if (files.length === 0) return null;
  const pictures = files.filter((f) => viewKindOf(f.name) === "image");
  return (
    <>
      {pictures.length > 0 && (
        <div className={`flex flex-wrap gap-1.5 ${className}`} data-testid="file-thumbs">
          {pictures.map((f) => (
            <FileThumb key={f.path} file={f} onView={setViewing} />
          ))}
        </div>
      )}
      <div className={`flex flex-wrap gap-1.5 ${className}`} data-testid="file-chips">
        {files.map((f) => (
          <FileChip key={f.path} file={f} onView={setViewing} />
        ))}
      </div>
      <FileViewer file={viewing} onClose={() => setViewing(null)} />
    </>
  );
}
