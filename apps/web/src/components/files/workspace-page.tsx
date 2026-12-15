"use client";

import type { MessageFile, WorkspaceEntry } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Download, File as FileIcon, Folder, FolderOpen, Upload } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { errorMessage, uploadWorkspaceFile, workspaceFileUrl } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { holdUntilSettled } from "@/lib/update-guard";
import { formatBytes, refreshWorkspace, useWorkspace } from "@/lib/skills-queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { FileViewer, viewKindOf } from "./file-chips";
import { UPLOAD_LIMIT_TEXT } from "../chat/composer";

/** "/workspace/a/b" → "a/b"; "" for the top. */
const rel = (p: string) => p.replace(/^\/?workspace\/?/, "").replace(/^\/+|\/+$/g, "");
const folderHref = (p: string) => (p ? `/arbetsyta?mapp=${encodeURIComponent(p)}` : "/arbetsyta");

type Upload = { id: string; name: string; progress: number; error: string | null };

/**
 * Arbetsyta: the files your bots read and write (shared by all your bots), as a simple browser:
 * folders, files, size, changed; open, download and upload. Nothing is deleted or renamed here.
 */
export function WorkspacePage() {
  const qc = useQueryClient();
  const params = useSearchParams();
  const path = rel(params.get("mapp") ?? "");
  const listing = useWorkspace(path);
  const [viewing, setViewing] = useState<MessageFile | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const parts = path ? path.split("/") : [];

  const [conflict, setConflict] = useState<File[] | null>(null);
  const upload = (files: File[]) => {
    const existing = new Set((listing.data?.entries ?? []).filter((e) => !e.isDir).map((e) => e.name));
    if (files.some((f) => existing.has(f.name))) return setConflict(files);
    send(files);
  };
  const send = (files: File[]) => {
    for (const file of files) {
      const u: Upload = { id: crypto.randomUUID(), name: file.name, progress: 0, error: null };
      setUploads((us) => [...us, u]);
      const patch = (p: Partial<Upload>) => setUploads((us) => us.map((x) => (x.id === u.id ? { ...x, ...p } : x)));
      holdUntilSettled("transfer", uploadWorkspaceFile(path ? `${path}/${file.name}` : file.name, file, (progress) => patch({ progress })))
        .then(() => {
          setUploads((us) => us.filter((x) => x.id !== u.id));
          refreshWorkspace(qc);
        })
        .catch((err: unknown) => patch({ error: errorMessage(err) }));
    }
  };

  const open = (e: WorkspaceEntry) => setViewing({ path: e.path, name: e.name, size: e.size });

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="workspace-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <FolderOpen className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Arbetsyta</h1>
        <span className="ml-auto" />
        <input
          ref={picker}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            upload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
          data-testid="workspace-file-input"
        />
        <Button variant="primary" size="sm" onClick={() => picker.current?.click()} data-testid="workspace-upload">
          <Upload className="size-3.5" aria-hidden />
          Ladda upp
        </Button>
      </header>
      <div
        className="scroll-thin min-h-0 flex-1 overflow-y-auto"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          upload(Array.from(e.dataTransfer.files));
        }}
      >
        <div className="mx-auto flex max-w-4xl flex-col gap-3 px-3 py-5 sm:px-6">
          <p className="text-[13px] text-text-3">
            Filerna som dina bots läser och skriver. Alla dina bots delar arbetsytan, och bara du ser den. Uppladdning: {UPLOAD_LIMIT_TEXT}.
          </p>
          <nav aria-label="Mapp" className="flex flex-wrap items-center gap-1 text-[13.5px]" data-testid="workspace-breadcrumbs">
            <Link href={folderHref("")} className="font-medium text-accent-text hover:underline">
              Arbetsyta
            </Link>
            {parts.map((p, i) => (
              <span key={i} className="inline-flex items-center gap-1">
                <ChevronRight className="size-3 text-text-3" aria-hidden />
                {i === parts.length - 1 ? (
                  <span className="font-medium" aria-current="page">
                    {p}
                  </span>
                ) : (
                  <Link href={folderHref(parts.slice(0, i + 1).join("/"))} className="text-accent-text hover:underline">
                    {p}
                  </Link>
                )}
              </span>
            ))}
          </nav>
          {uploads.length > 0 && (
            <ul className="flex flex-col gap-1" data-testid="workspace-uploads">
              {uploads.map((u) => (
                <li key={u.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-[13.5px]" data-testid="workspace-upload-row">
                  <span className="min-w-0 flex-1 truncate">{u.name}</span>
                  {u.error ? (
                    <span role="alert" className="text-danger" data-testid="workspace-upload-error">
                      {u.error}
                    </span>
                  ) : (
                    <span className="tabular text-text-3">{Math.round(u.progress * 100)} %</span>
                  )}
                  {u.error && (
                    <Button size="sm" variant="ghost" onClick={() => setUploads((us) => us.filter((x) => x.id !== u.id))}>
                      Stäng
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {listing.isPending ? (
            <div className="flex justify-center py-6 text-text-3">
              <Spinner label="Hämtar filerna" />
            </div>
          ) : listing.error ? (
            <p role="alert" className="text-[13.5px] text-danger">
              {errorMessage(listing.error)}
            </p>
          ) : listing.data.entries.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-[13.5px] text-text-3" data-testid="workspace-empty">
              {path ? "Mappen är tom." : "Arbetsytan är tom. Ladda upp en fil, eller be en bot skriva en."}
            </p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface" data-testid="workspace-list">
              {listing.data.entries.map((e) => {
                const r = rel(e.path);
                return (
                  <li key={e.path} className="group relative flex min-h-12 items-center gap-3 px-3 py-2 hover:bg-surface-2" data-testid="workspace-entry" data-name={e.name} data-dir={e.isDir || undefined}>
                    {e.isDir ? <Folder className="size-4 shrink-0 text-text-2" aria-hidden /> : <FileIcon className="size-4 shrink-0 text-text-3" aria-hidden />}
                    {e.isDir ? (
                      <Link href={folderHref(r)} className="min-w-0 flex-1 truncate text-[14px] font-medium after:absolute after:inset-0" data-testid="workspace-open">
                        {e.name}
                      </Link>
                    ) : viewKindOf(e.name) ? (
                      <button type="button" onClick={() => open(e)} className="min-w-0 flex-1 truncate text-left text-[14px] font-medium after:absolute after:inset-0" data-testid="workspace-open">
                        {e.name}
                      </button>
                    ) : (
                      <a href={workspaceFileUrl(e.path)} download={e.name} className="min-w-0 flex-1 truncate text-[14px] font-medium after:absolute after:inset-0" data-testid="workspace-open">
                        {e.name}
                      </a>
                    )}
                    <span className="tabular hidden w-20 shrink-0 text-right text-[13px] text-text-3 sm:inline" data-testid="workspace-size">
                      {e.isDir ? "" : formatBytes(e.size)}
                    </span>
                    <span className="hidden w-32 shrink-0 text-right text-[13px] text-text-3 sm:inline" title={formatFull(e.updatedAt)}>
                      {formatWhen(e.updatedAt)}
                    </span>
                    <span className="relative w-8 shrink-0">
                      {!e.isDir && (
                        <a
                          href={workspaceFileUrl(e.path)}
                          download={e.name}
                          aria-label={`Ladda ner ${e.name}`}
                          className="inline-flex size-8 items-center justify-center rounded-md text-text-2 hover:bg-surface-3 hover:text-text"
                          data-testid="workspace-download"
                        >
                          <Download className="size-4" aria-hidden />
                        </a>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
      <FileViewer file={viewing} onClose={() => setViewing(null)} />
      <Dialog open={conflict !== null} onOpenChange={(o) => !o && setConflict(null)} title="Ersätta filer?">
        <div className="flex flex-col gap-4" data-testid="workspace-conflict">
          <p className="text-[14px]">
            {(conflict ?? [])
              .filter((f) => (listing.data?.entries ?? []).some((e) => !e.isDir && e.name === f.name))
              .map((f) => `”${f.name}”`)
              .join(", ")}{" "}
            finns redan här. Den nya ersätter den gamla för alla dina bots.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              onClick={() => {
                send(conflict ?? []);
                setConflict(null);
              }}
              data-testid="workspace-replace"
            >
              Ersätt
            </Button>
            <Button onClick={() => setConflict(null)}>Avbryt</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
