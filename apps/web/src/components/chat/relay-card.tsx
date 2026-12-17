"use client";

import type { RelayPreview } from "@redaktionen/shared";
import { ExternalLink, MessageCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { formatTime } from "@/lib/format";
import { BotAvatar } from "../ui/avatar";
import type { Speaker } from "./message-item";
import type { RelayGroup } from "./relay-groups";

function Pictures({ preview, row }: { preview: RelayPreview; row: RelayPreview["entries"][number] }) {
  if (!row.attachments.length) return null;
  return <div className="flex flex-wrap items-center gap-2">
    {row.attachments.map(({ label, image }, i) => {
      const src = image === undefined ? null : preview.images[image];
      return src?.startsWith("data:image/webp;base64,") ?
        <img key={i} alt={label} src={src} className={label === "Dekal" ? "size-16 object-contain" : "max-h-60 max-w-full rounded-lg object-contain"} /> :
        <span key={i} className="text-[13px] text-text-2">{label} i Relay</span>;
    })}
  </div>;
}

function PreviewBody({ preview, count }: { preview: RelayPreview; count: number }) {
  const [expanded, setExpanded] = useState(false);
  const rows = preview.entries;
  const long = rows.length > 3 || rows.some(m => m.text.length > 400);
  const first = rows[0], sticker = first?.attachments[0]?.image;
  const repeated = first && rows.length > 1 && sticker !== undefined && rows.every(m =>
    !m.text && m.attachments.length === 1 && m.attachments[0]?.label === "Dekal" && m.attachments[0]?.image === sticker);
  return (
    <div className="mt-1 space-y-1.5">
      {preview.sender && <p className="text-[13px] font-medium text-text-2" dir="auto">{preview.sender}</p>}
      {repeated ? (
        <div className="flex items-center gap-2">
          <Pictures preview={preview} row={first} />
          <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[13px] font-medium" aria-label={rows.length + " likadana dekaler"}>× {rows.length}</span>
        </div>
      ) : (
        <>
          {(expanded ? rows : rows.slice(0, 3)).map((row, i) => (
            <div key={i} className="border-l-2 border-line-strong pl-2.5">
              {row.text && <p className="whitespace-pre-wrap" dir="auto">{!expanded && row.text.length > 400 ? row.text.slice(0, 400) + "…" : row.text}</p>}
              <Pictures preview={preview} row={row} />
              {!row.text && !row.attachments.length && <p className="text-text-2">Visa innehållet i Relay</p>}
            </div>
          ))}
          {long && <button className="text-[13px] font-medium text-accent hover:underline" aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}>{expanded ? "Visa mindre" : rows.length > 3 ? "Visa alla " + rows.length : "Visa hela meddelandet"}</button>}
        </>
      )}
      {rows.length < count && <p className="text-[13px] text-text-2">Visar {rows.length} av {count}. Se hela tråden i Relay.</p>}
    </div>
  );
}

export function RelayCard({ group, bot, at, highlighted }: {
  group: RelayGroup; bot: Speaker; at: string; highlighted: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [retry, setRetry] = useState(0);
  const [preview, setPreview] = useState<RelayPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const ids = group.ids.join(",");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Only for visible cards. Coalesce bursts and discard stale responses. No
  // private content in the shared message cache, Markdown or reply context.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    const timer = setTimeout(() => {
      api.relayPreview(bot.id, ids.split(",")).then(data => {
        if (active) { setFailed(false); setPreview(data); }
      }, () => { if (active) setFailed(true); });
    }, 350);
    return () => { active = false; clearTimeout(timer); };
  }, [bot.id, ids, group.count, visible, retry]);
  return (
    <div ref={ref} id={"msg-" + group.ids[0]} data-message-id={group.ids[0]} className="flex min-w-0 gap-3">
      <div className="w-7 shrink-0 pt-0.5"><BotAvatar avatar={bot.avatar} size={28} /></div>
      <div data-testid="relay-preview" className={"min-w-0 max-w-full rounded-2xl rounded-tl-md border border-line bg-surface px-4 py-2.5 text-[15px] leading-[1.55] [overflow-wrap:anywhere] sm:max-w-[85%]" +
        (highlighted ? " ring-2 ring-accent/60" : "")}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <MessageCircle aria-hidden className="size-4 text-text-2" />
          <strong>{group.label}</strong>
          <span className="text-[13px] text-text-2">Messenger{group.count > 1 ? " · " + group.count + " meddelanden" : ""}</span>
          <time className="ml-auto text-[12px] text-text-3" dateTime={at}>{formatTime(at)}</time>
        </div>
        {failed ? (
          <p className="mt-1 text-[13px] text-text-2">Kunde inte hämta innehållet.{" "}
            <button className="font-medium text-accent hover:underline" onClick={() => { setFailed(false); setRetry(n => n + 1); }}>Försök igen</button>
          </p>
        ) : preview ? <PreviewBody preview={preview} count={group.count} /> : <p className="text-[13px] text-text-2">Hämtar från Relay …</p>}
        <a className="mt-1.5 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline"
          href={group.url} target="_blank" rel="noopener noreferrer">Öppna i Relay <ExternalLink aria-hidden className="size-3.5" /></a>
      </div>
    </div>
  );
}
