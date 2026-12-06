"use client";

import type { ConnectorTriggerItem } from "@redaktionen/shared";
import { ArrowUpRight } from "lucide-react";
import { formatFull, formatRelative } from "@/lib/format";

/** Only plain web links become anchors; anything else (javascript:, data:, mailto: …) stays text. */
export function safeHttpLink(link: string | null): string | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The items a mail or file trigger found, as plain data (G-07): title, sender, time and a web link. Never rendered
 * as markdown or HTML – the text comes from outside.
 */
export function ConnectorItems({ items, kind, max = 5 }: { items: ConnectorTriggerItem[]; kind: "mail" | "file"; max?: number }) {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  return (
    <ul className="mt-1.5 space-y-1" data-testid="connector-items">
      {shown.map((item) => {
        const href = safeHttpLink(item.link);
        return (
          <li
            key={item.externalId}
            className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12.5px]"
            data-testid="connector-item"
          >
            <p className="font-medium text-text [overflow-wrap:anywhere]">
              {item.title || (kind === "mail" ? "(inget ämne)" : "(inget namn)")}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-text-3">
              {item.from && <span className="[overflow-wrap:anywhere]">{kind === "mail" ? `Från ${item.from}` : item.from}</span>}
              {item.time && (
                <time dateTime={item.time} title={formatFull(item.time)}>
                  {formatRelative(item.time)}
                </time>
              )}
              {href && (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline"
                >
                  Öppna
                  <ArrowUpRight className="size-3" aria-hidden />
                </a>
              )}
            </p>
          </li>
        );
      })}
      {rest > 0 && <li className="text-[11.5px] text-text-3">och {rest} till</li>}
    </ul>
  );
}
