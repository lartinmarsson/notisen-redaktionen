"use client";

import { ReportDecisionSchema, type ReportDecision } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, refresh, storeReportDecision } from "@/lib/queries";
import { Button } from "../ui/button";
import { TextArea } from "../ui/field";
import { useToast } from "../ui/toast";
import { Markdown } from "./markdown";

/** Options come exclusively from the report record. Never interpret chat text as a command. */
export function ReportDecisionCard({ botId, messageId, decision, inInbox = false }: {
  botId: string;
  messageId: string;
  decision: ReportDecision;
  inInbox?: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState("");
  const otherButton = useRef<HTMLButtonElement>(null);
  const titleId = `report-${messageId}-title`;
  const fieldId = `report-${messageId}-instruction`;
  const locked = !!decision.selected;
  const custom = decision.options.some(o => o.id === "other");
  const open = custom && editing && !locked;
  const drafted = (id: string) => id === "draft" && !!decision.draft;

  function cancel() {
    setEditing(false);
    setInstruction("");
    setError(null);
    otherButton.current?.focus();
  }

  async function choose(choice: string) {
    if (busy || locked || drafted(choice)) return;
    if (choice === "other" && (!open || !instruction.trim())) return;
    setError(null);
    setBusy(choice);
    try {
      const response = await api.decideReport(botId, messageId, choice, choice === "other" ? instruction.trim() : undefined);
      const updated = ReportDecisionSchema.parse(response.decision);
      if (!updated.selected && !(choice === "draft" && updated.draft) &&
          !(choice === "check_comment" && updated.options.some(o => o.id === "hide_comment"))) throw new Error("Missing decision");
      storeReportDecision(qc, botId, messageId, updated);
      // The inbox removes the answered card immediately. Keep its receipt visible.
      if (inInbox && custom && updated.selected && updated.result && (choice === "apply" || choice === "other"))
        toast.info(updated.result);
      if (choice === "check_comment") await refresh(qc, { queryKey: qk.messages(botId), exact: true });
    } catch (err) {
      // Another tab may already have decided, or only the response may have been lost.
      setError(errorMessage(err));
      await refresh(qc, { queryKey: qk.messages(botId), exact: true });
    } finally {
      setBusy(null);
      void refresh(qc, { queryKey: qk.inbox, exact: true });
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      data-testid="report-decision"
      className="mt-2 w-full min-w-0 max-w-lg rounded-2xl border border-line bg-surface p-2.5 [overflow-wrap:anywhere] sm:w-[85%]"
    >
      <h3 id={titleId} className="px-1.5 pt-1 pb-2.5 text-[15px] leading-snug font-semibold">{decision.question}</h3>
      <div className="grid gap-1">
        {decision.options.map((option, index) => {
          const selected = option.id === decision.selected;
          const other = option.id === "other";
          return (
            <button
              type="button"
              key={option.id}
              ref={other ? otherButton : undefined}
              disabled={locked || busy !== null || drafted(option.id)}
              aria-pressed={selected}
              aria-expanded={other && !locked ? open : undefined}
              aria-controls={other && open ? fieldId : undefined}
              onClick={() => {
                if (!other) return void choose(option.id);
                if (open) return cancel();
                setError(null);
                setEditing(true);
              }}
              className={`flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-xl border p-2 text-left text-sm transition-colors enabled:cursor-pointer focus-visible:outline-2 focus-visible:outline-accent ${
                selected ? "border-accent/50 bg-accent/10" : "border-transparent enabled:hover:border-line-strong enabled:hover:bg-surface-2 disabled:text-text-3"
              }`}
            >
              <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line-strong bg-surface-2 text-[13px] font-semibold">
                {custom ? index + 1 : "ABCD"[index]}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{option.label}</span>
                  {!locked && option.id === decision.recommended && (
                    <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent-text">Rekommenderas</span>
                  )}
                </span>
                {option.detail && <span className="mt-0.5 block text-[13px] whitespace-pre-wrap text-text-2">{option.detail}</span>}
                {option.preview && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className="mt-2 max-h-56 w-full rounded-lg bg-surface-2 object-contain"
                    src={option.preview} alt={option.id === "photo_keep" ? "Nuvarande Facebookbild" : option.label}
                    loading="lazy" referrerPolicy="no-referrer" />
                )}
              </span>
              {(selected || (!locked && drafted(option.id))) && <Check className="size-4 shrink-0 text-accent" aria-hidden />}
              {!locked && !drafted(option.id) && busy === option.id && <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />}
            </button>
          );
        })}
      </div>
      {open && (
        <form className="mx-1.5 mt-1 flex min-w-0 flex-col gap-2" onSubmit={event => {
          event.preventDefault();
          void choose("other");
        }}>
          <TextArea
            id={fieldId}
            autoFocus
            aria-label="Skriv här vad vi ska göra"
            placeholder="Skriv här vad vi ska göra"
            className="min-w-0 text-base sm:text-sm"
            rows={3}
            maxLength={1500}
            required
            disabled={busy !== null}
            value={instruction}
            onChange={event => setInstruction(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.stopPropagation();
                cancel();
              }
            }}
          />
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={cancel} disabled={busy !== null}>Avbryt</Button>
            <Button type="submit" variant="primary" disabled={busy !== null || !instruction.trim()}>Skicka</Button>
          </div>
        </form>
      )}
      <div role="status" className="mx-1.5 mt-2 text-[13px] text-text-2 empty:hidden">
        {decision.result ? <Markdown text={decision.result} /> : locked ? "Valet har registrerats." :
          busy ? "Skickar ditt val …" : decision.draft ? <span className="sr-only">Mejlutkastet är klart. Du kan fortfarande välja ett annat alternativ.</span> : null}
      </div>
      {decision.draft && (
        <div className="mt-2 rounded-xl bg-surface-2 p-3" data-testid="report-draft">
          <h4 className="mb-1.5 text-[13px] font-semibold text-text-2">Mejlutkast · Inget skickat</h4>
          <p className="text-sm whitespace-pre-wrap select-text">{decision.draft}</p>
        </div>
      )}
      {error && !locked && <p role="alert" className="mx-1.5 mt-2 text-[13px] text-danger">{error}</p>}
    </section>
  );
}
