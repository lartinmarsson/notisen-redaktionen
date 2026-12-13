"use client";

import type { MemoryNote } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { MessageSquareQuote } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { Button } from "../ui/button";
import { ErrorText, TextArea } from "../ui/field";

function NoteItem({ note }: { note: MemoryNote }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState(note.text);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["memory"] });
      setEditing(false);
      setConfirming(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-1.5 py-3" data-testid="memory-note">
      {editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.updateMemory(note.id, text));
          }}
        >
          <TextArea rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} aria-label="Anteckningens text" />
          <div className="flex gap-2">
            <Button size="sm" type="submit" variant="primary" disabled={busy || !text.trim()}>
              Spara
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setText(note.text);
                setEditing(false);
              }}
            >
              Avbryt
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-[13.5px] leading-snug" data-testid="memory-text">
          {note.text}
        </p>
      )}
      <div className="flex flex-col gap-1 text-xs text-text-3">
        {note.sourceExcerpt ? (
          <p className="flex items-start gap-1.5" data-testid="memory-source">
            <MessageSquareQuote className="mt-px size-3 shrink-0" aria-hidden />
            <span>
              Från ditt meddelande{note.sourceAt ? ` ${formatWhen(note.sourceAt)}` : ""}:{" "}
              <q className="text-text-2">{note.sourceExcerpt}</q>
            </span>
          </p>
        ) : note.createdBy === "import" ? (
          <p>Från det du klistrade in från en annan AI-assistent.</p>
        ) : (
          <p>Källmeddelandet finns inte längre.</p>
        )}
        <p data-testid="memory-created-by" data-created-by={note.createdBy}>
          {note.createdBy === "auto" ? "Sparad automatiskt" : note.createdBy === "import" ? "Importerad" : "Sparad på din begäran"}{" "}
          {formatWhen(note.createdAt)}
          {note.updatedAt !== note.createdAt ? ` · ändrad ${formatWhen(note.updatedAt)}` : ""}
        </p>
      </div>
      {!editing && (
        <div className="flex items-center gap-1">
          {confirming ? (
            <>
              <span className="mr-1 text-xs">Radera anteckningen?</span>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void run(() => api.deleteMemory(note.id))}>
                Radera
              </Button>
              <Button size="sm" onClick={() => setConfirming(false)}>
                Behåll
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`Ändra: ${note.text}`}>
                Ändra
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label={`Radera: ${note.text}`}>
                Radera
              </Button>
            </>
          )}
        </div>
      )}
      <ErrorText error={error} />
    </li>
  );
}

export function MemoryList({ notes, empty, testId }: { notes: MemoryNote[]; empty: string; testId: string }) {
  if (notes.length === 0) return <p className="py-2 text-[13px] text-text-3" data-testid={testId}>{empty}</p>;
  return (
    <ul className="divide-y divide-line" data-testid={testId}>
      {notes.map((n) => (
        <NoteItem key={n.id} note={n} />
      ))}
    </ul>
  );
}
