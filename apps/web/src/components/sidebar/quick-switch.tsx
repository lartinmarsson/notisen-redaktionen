"use client";

import { Hash, Search, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Popover } from "radix-ui";
import { useEffect, useId, useRef, useState } from "react";
import { botIdInPath, switchBotChat } from "@/lib/bot-path";
import { useBots, useColleagueBots, useGroups } from "@/lib/queries";
import { BotAvatar } from "../ui/avatar";
import { IconButton } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { useThreadIntent } from "./use-thread-intent";

/** Search loaded names and roles locally. A colleague's profile never preloads private conversation data. */
export function QuickSwitch({ onNavigate }: { onNavigate?: () => void }) {
  const [open, setOpen] = useState<"sidebar" | "dialog" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [mac, setMac] = useState(false);
  useEffect(() => {
    setMac(/Mac|iPad|iPhone/.test(navigator.platform));
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      if (search.current) {
        e.preventDefault();
        search.current.select();
        return;
      }
      if (document.querySelector('[role="dialog"]') && !onNavigate) return;
      e.preventDefault();
      // The desktop sidebar is hidden when a phone's drawer is closed.
      setOpen(trigger.current?.getClientRects().length ? "sidebar" : "dialog");
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onNavigate]);
  const results = <SwitchResults search={search} inline={open === "sidebar"} close={() => { setOpen(null); onNavigate?.(); }} />;
  return (
    <Popover.Root open={open === "sidebar"} onOpenChange={(show) => setOpen(show ? "sidebar" : null)}>
      <Popover.Trigger asChild>
        <IconButton
          ref={trigger}
          className="size-8 data-[state=open]:bg-surface-2 data-[state=open]:text-accent-text"
          data-testid="quick-switch"
          label="Sök bot eller grupp"
          title={`Sök bot eller grupp (${mac ? "⌘ K" : "Ctrl K"})`}
          aria-keyshortcuts="Control+k Meta+k"
        >
          <Search className="size-4" aria-hidden />
        </IconButton>
      </Popover.Trigger>
      {/* Anchor the picker to the full row just below the header icons. */}
      <Popover.Anchor className="col-span-full row-start-2" />
      <Popover.Portal>
        <Popover.Content
          aria-label="Byt samtal"
          sideOffset={6}
          collisionPadding={6}
          className="z-50 flex max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] flex-col rounded-xl border border-line bg-surface p-1 shadow-pop"
          onOpenAutoFocus={(event) => { event.preventDefault(); search.current?.focus(); }}
        >
          {results}
        </Popover.Content>
      </Popover.Portal>
      {open === "dialog" && (
        <Dialog title="Byt samtal" open onOpenChange={() => setOpen(null)} width="max-w-lg" initialFocus={search}>
          {results}
        </Dialog>
      )}
    </Popover.Root>
  );
}

function SwitchResults({ close, search, inline }: { close: () => void; search: React.RefObject<HTMLInputElement | null>; inline: boolean }) {
  const router = useRouter();
  const path = usePathname();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const bots = useBots().data ?? [];
  const groups = useGroups().data ?? [];
  const colleagues = useColleagueBots().data ?? [];
  const term = query.trim().toLocaleLowerCase("sv");
  const results = [
    ...bots.filter((b) => !b.archived && (!b.hidden || term)).map((b) => ({
      name: b.name, href: `/bot/${b.id}`, own: b.id, avatar: b.avatar, label: b.label || b.area || "Min bot",
      status: b.status === "waiting" ? "Behöver dig" : b.status === "error" ? "Fel" :
        b.paused ? "Pausad" : b.status === "working" ? "Arbetar" : "",
    })),
    ...groups.filter((g) => !g.archived).map((g) => ({
      name: g.name, href: `/grupp/${g.id}`, own: g.id, avatar: null, label: "Grupp", status: "",
    })),
    ...colleagues.map((b) => ({
      name: b.name, href: `/bot/${b.id}`, own: undefined, avatar: b.avatar, label: [b.ownerName, b.label].filter(Boolean).join(" · "), status: "",
    })),
  ].filter((r) => term ? `${r.name} ${r.label}`.toLocaleLowerCase("sv").includes(term) : r.href !== path);
  const current = results[index] ?? results[0];
  const active = current ? results.indexOf(current) : -1;
  const intent = useThreadIntent(current?.own, current?.href.startsWith("/grupp/") ? "group" : "bot");
  useEffect(() => {
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
    intent.onFocus();
    return intent.onBlur;
  }, [active, listId, intent.onFocus, intent.onBlur]);
  const go = ({ href, own }: (typeof results)[number]) => {
    close();
    if (own && botIdInPath(href) === own && switchBotChat(own)) return;
    router.push(href);
  };
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 rounded-lg border border-line-strong pr-1 pl-2.5 focus-within:ring-2 focus-within:ring-accent/30">
        <Search className="size-4 shrink-0 text-text-3" aria-hidden />
        <input
          ref={search}
          className="min-w-0 flex-1 bg-transparent py-2 text-base outline-none focus-visible:outline-none md:text-[14px]"
          role="combobox" aria-label="Sök bot eller grupp" aria-controls={listId} aria-expanded aria-autocomplete="list"
          aria-activedescendant={current ? `${listId}-${active}` : undefined}
          placeholder="Namn, roll eller grupp" value={query} autoComplete="off"
          onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !current) return;
            if (e.key === "Enter") {
              e.preventDefault();
              go(current);
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
          }}
        />
        {inline && (
          <Popover.Close asChild>
            <IconButton label="Stäng sökningen" size="sm"><X className="size-4" aria-hidden /></IconButton>
          </Popover.Close>
        )}
      </div>
      <ul role="listbox" id={listId} aria-label="Samtal" className="scroll-thin mt-1 max-h-[50dvh] overflow-y-auto overscroll-contain">
        {results.map((r, i) => (
          <li key={r.href} role="option" aria-selected={i === active} id={`${listId}-${i}`}
            onMouseMove={() => setIndex(i)} onClick={() => go(r)}
            className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 aria-selected:bg-accent-soft">
            {r.avatar ? <BotAvatar avatar={r.avatar} size={28} /> : <Hash className="mx-1 size-5" aria-hidden />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium">{r.name}</span>
              <span className="block truncate text-xs text-text-2">{r.label}</span>
            </span>
            {r.status && <span className="shrink-0 text-xs font-medium text-text-2">{r.status}</span>}
          </li>
        ))}
      </ul>
      {!current && <p className="px-2 py-5 text-center text-sm text-text-2" role="status">{term ? "Ingen träff. Prova ett annat namn." : "Du har inga andra samtal ännu."}</p>}
    </>
  );
}
