"use client";

import type { Message, Run } from "@redaktionen/shared";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { excerpt } from "@/lib/format";
import { Markdown } from "./markdown";

/** Leave the original intact for search, quoting and expanding. Only render one body at a time. */
export function WorkDetails({ preview, children, highlighted, label }: {
  preview: ReactNode;
  children: ReactNode;
  highlighted?: boolean;
  label: string;
}) {
  const [open, setOpen] = useState(!!highlighted);
  const id = useId();
  // A search result can be in the folded part of an already mounted message.
  useEffect(() => { if (highlighted) setOpen(true); }, [highlighted]);
  return (
    <>
      {!open && <div data-testid="work-preview">{preview}</div>}
      <button
        type="button"
        data-work-toggle
        aria-expanded={open}
        aria-controls={id}
        className="flex min-h-9 items-center gap-1 rounded-md text-[13px] font-medium text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent"
        onClick={() => setOpen(!open)}
      >
        <ChevronRight className={open ? "size-3.5 rotate-90" : "size-3.5"} aria-hidden />
        {open ? "Dölj detaljer" : label}
      </button>
      <div id={id} hidden={!open}>{open && children}</div>
    </>
  );
}

/** Keep direct requests, decisions and unfinished work visible in full. */
export function AnswerText({ message, run, highlighted }: { message: Message; run?: Run; highlighted?: boolean }) {
  const text = message.text;
  if (!text) return <span className="text-text-3">(tomt svar)</span>;
  const full = <Markdown text={text} />;
  if (!run || run.manual || run.status !== "completed" || message.status !== "complete" || message.reportDecision ||
      !["handoff", "routine", "webhook", "board_trigger", "connector_trigger"].includes(run.trigger) ||
      (text.length <= 420 && text.split("\n").length <= 6)) return full;

  // Only parse whole paragraphs as Markdown. Never turn a truncated URL into a clickable link.
  const [first = "", next] = text.trim().split(/\r?\n\s*\r?\n/, 2);
  const visibleLength = (part: string) => part.replace(/https?:\/\/\S{45,}/g, "länk").length;
  // Space for a short verification or qualification after the headline and article URL.
  const lead = next && visibleLength(first) + visibleLength(next) <= 210 ? first + "\n\n" + next : first;
  const preview = lead.length <= 1024 && visibleLength(lead) <= 300 && lead.split("\n").length <= 4
    ? <Markdown text={lead} compactUrls />
    : <p className="[overflow-wrap:anywhere]">{excerpt(lead, 190)}</p>;
  return (
    <WorkDetails preview={preview} highlighted={highlighted} label="Visa hela rapporten">
      {full}
    </WorkDetails>
  );
}
