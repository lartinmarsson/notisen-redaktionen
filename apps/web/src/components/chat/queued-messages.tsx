"use client";

import type { Message } from "@redaktionen/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ListOrdered, Paperclip, Pencil, Undo2, X } from "lucide-react";
import { useId, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { excerpt } from "@/lib/format";
import { qk, refresh } from "@/lib/queries";
import { upsertMessage } from "@/lib/realtime-cache";
import { useUpdateGuard } from "@/lib/update-guard";
import { Button, IconButton } from "../ui/button";
import { TextArea } from "../ui/field";

export function queueLabel(count: number) {
  return count > 0 ? count + (count === 1 ? " meddelande i kö" : " meddelanden i kö") : null;
}

function Attachments({ files }: Pick<Message, "files">) {
  if (!files.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs text-text-3" title={files.map(f => f.name).join(", ")}>
      <Paperclip className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{files[0]!.name}</span>
      {files.length > 1 && <span className="shrink-0">+{files.length - 1}</span>}
    </span>
  );
}

type Props = { botId: string; count: number; focusComposer: () => void };
type Change = { message: Message; text?: string };

/** Only the owner's actual waiting messages. A missing run id alone does not mean queued. */
export function QueuedMessages({ botId, count, focusComposer }: Props) {
  const qc = useQueryClient();
  const listId = useId();
  const [open, setOpen] = useState(true);
  const [edit, setEdit] = useState<Required<Change> | null>(null);
  useUpdateGuard(edit && edit.text !== edit.message.text ? "edit" : null);
  // A new count starts a fresh read, including when a previously empty queue reopens.
  const key = [...qk.queuedMessages(botId), count];
  const queue = useQuery({
    // Cancel an obsolete read so a 1 → 0 → 1 transition cannot reuse the first request.
    queryKey: key, queryFn: ({ signal }) => api.queuedMessages(botId, signal), enabled: count > 0,
    staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: true,
  });
  const messages = count ? queue.data?.messages : [];
  const label = queueLabel(messages?.length ?? count);
  const change = useMutation({
    networkMode: "always", retry: false,
    mutationFn: ({ message: m, text }: Change) => text === undefined
      ? api.cancelQueuedMessage(botId, m.id, m.updatedAt)
      : api.editQueuedMessage(botId, m.id, text.trim(), m.updatedAt),
    onSuccess: ({ message }) => {
      upsertMessage(qc, botId, message);
      setEdit(null);
    },
    onError: err => {
      if (err instanceof ApiError && err.status === 409) {
        void refresh(qc, { queryKey: qk.queuedMessages(botId) });
        void refresh(qc, { queryKey: qk.messages(botId) });
      }
    },
  });
  if (!label && !edit && !change.error) return null;
  const current = edit && messages?.find(m => m.id === edit.message.id);
  const stale = edit && messages && current?.updatedAt !== edit.message.updatedAt && !change.isPending;
  const disabled = !edit || !current || !!stale || change.isPending || !edit.text.trim() || edit.text.trim() === edit.message.text;
  const dismiss = () => { setEdit(null); change.reset(); focusComposer(); };
  const submit = () => {
    if (edit && !disabled) change.mutate(edit, { onSuccess: focusComposer });
  };
  const error = stale
    ? current ? "Meddelandet har ändrats. Din text finns kvar här för kopiering."
      : "Meddelandet har lämnat kön. Din text finns kvar här för kopiering."
    : change.error ? errorMessage(change.error) : null;

  return (
    <div className="shrink-0 px-3 pb-2 sm:px-6">
      <section aria-label="Meddelandekö" data-testid="queued-messages"
        className="mx-auto max-w-3xl overflow-hidden rounded-2xl border border-line bg-surface text-sm shadow-card">
        <button type="button" aria-controls={listId} aria-expanded={open} aria-label={label ?? "Kön är tom"} onClick={() => setOpen(v => !v)}
          className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-[13px] font-medium hover:bg-surface-2">
          <ListOrdered className="size-4 shrink-0 text-accent-text" aria-hidden />
          <span className="shrink-0" role="status">{label ?? "Kön är tom"}</span>
          {!open && <span className="truncate font-normal text-text-3">{edit ? "Redigerar …" : excerpt(messages?.[0]?.text ?? "")}</span>}
          <ChevronDown className={`ml-auto size-4 shrink-0 text-text-3 ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
        <div id={listId} hidden={!open} className="max-h-[min(32dvh,13rem)] overflow-y-auto overscroll-contain border-t border-line">
          {error && (
            <div className="flex items-center justify-between gap-2 px-3 py-1 text-[13px] text-danger" role="alert">
              {error}
              {!edit && <IconButton label="Stäng meddelandet" onClick={dismiss}><X className="size-4" /></IconButton>}
            </div>
          )}
          {edit ? (
            <div className="space-y-2 p-2.5">
              <TextArea autoFocus rows={2} maxLength={20000} aria-label="Redigera köat meddelande" value={edit.text}
                className="max-h-28 text-base sm:text-sm" readOnly={change.isPending || !!stale}
                onChange={event => setEdit({ ...edit, text: event.target.value })}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Escape" && !change.isPending) { event.preventDefault(); dismiss(); }
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
                }} />
              <div className="flex items-center justify-end gap-1.5">
                <div className="mr-auto min-w-0"><Attachments files={edit.message.files} /></div>
                <Button variant="ghost" onClick={dismiss} disabled={change.isPending}>{stale ? "Stäng" : "Avbryt"}</Button>
                {!stale && <Button variant="primary" onClick={submit} disabled={disabled}>
                  <Check className="size-4" aria-hidden />{change.isPending ? "Sparar …" : "Spara"}
                </Button>}
              </div>
            </div>
          ) : queue.isError && count > 0 ? (
            <div role="alert" className="flex items-center justify-between gap-2 px-3 py-1 text-[13px] text-text-2">
              Kunde inte hämta kön.
              <Button variant="ghost" onClick={() => void queue.refetch()} disabled={queue.isFetching}>Försök igen</Button>
            </div>
          ) : !messages ? (
            <div className="px-3 py-2 text-[13px] text-text-3">Hämtar meddelanden …</div>
          ) : (
            <ol className="divide-y divide-line">
              {messages.map((message, i) => (
                <li key={message.id} className="flex min-h-11 items-center gap-2 px-2 py-1 sm:pl-3">
                  <span className="tabular grid size-5 shrink-0 place-items-center rounded-full bg-accent-soft text-xs font-medium text-accent-text">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate" title={excerpt(message.text, 500)}>{excerpt(message.text, 200)}</p>
                    <Attachments files={message.files} />
                  </div>
                  <div className="flex items-center">
                    <IconButton label={`Redigera meddelande ${i + 1}`} disabled={change.isPending}
                      onClick={() => { change.reset(); setEdit({ message, text: message.text }); }}>
                      <Pencil className="size-4" aria-hidden />
                    </IconButton>
                    <Button variant="ghost" aria-label={`Ångra meddelande ${i + 1}`} title="Ta bort ur kön"
                      className="min-w-9 px-2 text-text-2" disabled={change.isPending}
                      onClick={() => change.mutate({ message }, { onSuccess: focusComposer })}>
                      <Undo2 className="size-4" aria-hidden /><span className="hidden sm:inline">Ångra</span>
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
    </div>
  );
}
