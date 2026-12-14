"use client";

import { Hash, Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { useBots, useColleagueBots, useGroups } from "@/lib/queries";
import { BotAvatar } from "../ui/avatar";
import { Dialog } from "../ui/dialog";
import { useThreadIntent } from "./use-thread-intent";

/** Search loaded names and roles locally. A colleague's profile never preloads private conversation data. */
export function QuickSwitch({ onNavigate }: { onNavigate?: () => void }) {
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const [mac, setMac] = useState(false);
  useEffect(() => {
    setMac(/Mac|iPad|iPhone/.test(navigator.platform));
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      if (document.querySelector('[role="dialog"]') && !onNavigate) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onNavigate]);
  return (
    <>
      <button
        type="button"
        className="mx-3 mt-1 mb-3 flex items-center gap-2.5 rounded-xl border border-line bg-surface-2/60 px-3 py-2.5 text-[13px] text-text-2 hover:border-line-strong hover:bg-surface-2 lg:mx-4"
        data-testid="quick-switch"
        aria-keyshortcuts="Control+k Meta+k"
        onClick={() => setOpen(true)}
      >
        <Search className="size-4" aria-hidden />
        Sök bot eller grupp
        <kbd className="ml-auto hidden rounded-md border border-line bg-surface px-1.5 font-sans text-[11px] text-text-3 md:block">{mac ? "⌘ K" : "Ctrl K"}</kbd>
      </button>
      <Dialog title="Byt samtal" open={open} onOpenChange={setOpen} width="max-w-lg" initialFocus={search}>
        <SwitchResults search={search} close={() => { setOpen(false); onNavigate?.(); }} />
      </Dialog>
    </>
  );
}

function SwitchResults({ close, search }: { close: () => void; search: React.RefObject<HTMLInputElement | null> }) {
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
  const go = (href: string) => {
    close();
    router.push(href);
  };
  return (
    <>
      <div className="flex items-center gap-2 rounded-xl border border-line-strong px-3 focus-within:ring-2 focus-within:ring-accent/30">
        <Search className="size-4 text-text-3" aria-hidden />
        <input
          ref={search}
          className="min-w-0 flex-1 bg-transparent py-3 text-base outline-none focus-visible:outline-none"
          role="combobox" aria-label="Sök bot eller grupp" aria-controls={listId} aria-expanded aria-autocomplete="list"
          aria-activedescendant={current ? `${listId}-${active}` : undefined}
          placeholder="Namn, roll eller grupp" value={query} autoComplete="off"
          onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !current) return;
            if (e.key === "Enter") {
              e.preventDefault();
              go(current.href);
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
          }}
        />
      </div>
      <ul role="listbox" id={listId} aria-label="Samtal" className="scroll-thin mt-3 max-h-[50dvh] overflow-y-auto">
        {results.map((r, i) => (
          <li key={r.href} role="option" aria-selected={i === active} id={`${listId}-${i}`}
            onMouseMove={() => setIndex(i)} onClick={() => go(r.href)}
            className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 aria-selected:bg-accent-soft">
            {r.avatar ? <BotAvatar avatar={r.avatar} size={32} /> : <Hash className="mx-1.5 size-5" aria-hidden />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium">{r.name}</span>
              <span className="block truncate text-xs text-text-2">{r.label}</span>
            </span>
            {r.status && <span className="text-xs font-medium text-text-2">{r.status}</span>}
          </li>
        ))}
      </ul>
      {!current && <p className="py-5 text-center text-sm text-text-2" role="status">{term ? "Ingen träff. Prova ett annat namn." : "Du har inga andra samtal ännu."}</p>}
    </>
  );
}
