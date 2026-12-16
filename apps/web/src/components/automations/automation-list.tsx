"use client";

import type { Bot } from "@redaktionen/shared";
import { ChevronDown, Plus, Search } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useEffect, useMemo, useState } from "react";
import {
  type Automation,
  type Grouping,
  groupAutomations,
  matches,
  type StatusFilter,
} from "@/lib/automations";
import { useMediaQuery } from "@/lib/use-media-query";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { TypeIcon } from "../ui/status";
import { Switch } from "../ui/switch";
import { AutomationDetail } from "./automation-detail";
import { AutomationRow } from "./automation-row";
import { NewEventDialog, NewRoutineDialog, type NewEventKind } from "./new-dialogs";
import { useAutomationActions } from "./use-automation-actions";
import { WeekView } from "./week-view";

const GROUPINGS: { value: Grouping; label: string }[] = [
  { value: "time", label: "Tid" },
  { value: "rhythm", label: "Rytm" },
  { value: "bot", label: "Bot" },
  { value: "own", label: "Egen grupp" },
];

const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "Alla" },
  { value: "active", label: "Aktiva" },
  { value: "paused", label: "Pausade" },
];

/** The grouping, remembered per person (and per place: the page or a bot's tab). */
function useStoredGrouping(key: string): [Grouping, (g: Grouping) => void] {
  const [g, setG] = useState<Grouping>("time");
  useEffect(() => {
    const v = localStorage.getItem(key);
    if (v === "time" || v === "rhythm" || v === "bot" || v === "own") setG(v);
  }, [key]);
  return [
    g,
    (next) => {
      setG(next);
      localStorage.setItem(key, next);
    },
  ];
}

/** Something that needs the owner, with the reason and the one action that fixes it. */
function AttentionRow({ a, bot, compactRoutine, onOpen }: { a: Automation; bot: Bot | undefined; compactRoutine: boolean; onOpen: () => void }) {
  const actions = useAutomationActions(a, bot?.name ?? "Boten");
  const pausedAfterFailures = a.source.kind === "routine" && a.status === "paused";
  return (
    <li className="flex items-center gap-3 px-3 py-2.5" data-testid="attention-row" data-key={a.key}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-attention-line/60 bg-surface">
        <TypeIcon type={a.kind} />
      </span>
      <button type="button" className="min-w-0 flex-1 text-left" onClick={onOpen} aria-label={`${a.name}: visa detaljer`}>
        <span className="block truncate text-[14px] font-medium">{a.name}</span>
        <span className="block text-[13px] text-attention" data-testid="attention-reason">
          {a.attention}
          {compactRoutine ? ` · ${a.when}` : bot ? ` · ${bot.name}` : ""}
        </span>
      </button>
      {pausedAfterFailures ? (
        <Button size="sm" disabled={actions.busy} onClick={actions.toggle} data-testid="attention-fix">
          Återuppta
        </Button>
      ) : compactRoutine ? (
        <Switch label={`Aktiv rutin: ${a.name}`} checked={a.status === "active"} disabled={actions.busy} onCheckedChange={actions.toggle} />
      ) : (
        <Button size="sm" onClick={onOpen} data-testid="attention-fix">
          {a.kind === "scan" ? "Visa budgeten" : "Visa historiken"}
        </Button>
      )}
    </li>
  );
}

/**
 * Everything that runs by itself, as rows: grouped by time, rhythm, bot or own group, things
 * that need attention first, a filter and a search, and a week view. Used on the Automationer
 * page (every bot) and in a bot's Automatik tab (that bot).
 */
export function AutomationList({
  items,
  bots,
  loading,
  error,
  place,
  scopeBot,
}: {
  items: Automation[];
  /** The bots whose names and colours are shown (own bots). */
  bots: Bot[];
  loading: boolean;
  error: string | null;
  /** Where the list is (for the remembered grouping): "page" or "bot". */
  place: "page" | "bot";
  /** In a bot's tab: that bot (no bot column, no Bot grouping, new things for it). */
  scopeBot?: Bot;
}) {
  const { me } = useShell();
  const wide = useMediaQuery("(min-width: 768px)");
  const [grouping, setGrouping] = useStoredGrouping(`redaktionen:automations:${place}:${me.id}`);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"list" | "week">("list");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [newRoutine, setNewRoutine] = useState(false);
  const [newEvent, setNewEvent] = useState<NewEventKind | null>(null);

  // Only an item from the signed-in owner's list can open from a link.
  useEffect(() => {
    if (place !== "page") return;
    const id = new URLSearchParams(window.location.search).get("rutin");
    if (id) setOpenKey("routine-" + id);
  }, [place]);

  const groupings = GROUPINGS.filter((g) => (g.value !== "bot" || !scopeBot));
  const activeGrouping = groupings.some((g) => g.value === grouping) ? grouping : "time";
  const nameOf = (id: string) => bots.find((b) => b.id === id)?.name ?? "";

  const shown = useMemo(() => items.filter((a) => matches(a, filter, search, nameOf(a.botId))), [items, filter, search, bots]);
  const attention = shown.filter((a) => a.attention);
  const rest = shown.filter((a) => !a.attention);
  const sections = groupAutomations(rest, activeGrouping, bots);
  const open = openKey ? (items.find((a) => a.key === openKey) ?? null) : null;
  const openItem = (a: Automation, edit = false) => {
    setOpenKey(a.key);
    setEditing(edit);
  };
  const showWeek = view === "week" && wide;

  return (
    <div className="flex flex-col gap-4" data-testid="automation-list">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => setNewRoutine(true)} data-testid="new-routine">
          <Plus className="size-4" aria-hidden />
          Ny rutin
        </Button>
        {scopeBot && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button data-testid="new-event">
                Starta vid händelse
                <ChevronDown className="size-3.5" aria-hidden />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="start" sideOffset={4} className="z-50 min-w-[200px] rounded-lg border border-line bg-surface p-1 text-[13.5px] shadow-pop">
                <DropdownMenu.Item className="flex h-8 items-center gap-2 rounded-md px-2.5 outline-none data-[highlighted]:bg-surface-2" onSelect={() => setNewEvent("webhook")} data-testid="new-webhook">
                  <TypeIcon type="webhook" className="size-3.5" />
                  Ny webhook
                </DropdownMenu.Item>
                <DropdownMenu.Item className="flex h-8 items-center gap-2 rounded-md px-2.5 outline-none data-[highlighted]:bg-surface-2" onSelect={() => setNewEvent("board")} data-testid="new-board-trigger">
                  <TypeIcon type="board" className="size-3.5" />
                  Ny tavelbevakning
                </DropdownMenu.Item>
                <DropdownMenu.Item className="flex h-8 items-center gap-2 rounded-md px-2.5 outline-none data-[highlighted]:bg-surface-2" onSelect={() => setNewEvent("mail")} data-testid="new-mail-trigger">
                  <TypeIcon type="mail" className="size-3.5" />
                  Nytt mejl
                </DropdownMenu.Item>
                <DropdownMenu.Item className="flex h-8 items-center gap-2 rounded-md px-2.5 outline-none data-[highlighted]:bg-surface-2" onSelect={() => setNewEvent("file")} data-testid="new-file-trigger">
                  <TypeIcon type="file" className="size-3.5" />
                  Ny fil
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
        {wide && place === "page" && (
          <Segmented
            label="Visa som"
            value={view}
            options={[
              { value: "list", label: "Lista" },
              { value: "week", label: "Vecka" },
            ]}
            onChange={setView}
            testId="automation-view"
            className="ml-auto"
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!showWeek && <Segmented label="Gruppera" value={activeGrouping} options={groupings} onChange={setGrouping} testId="automation-grouping" />}
        <Segmented label="Visa" value={filter} options={FILTERS} onChange={setFilter} testId="automation-filter" />
        <label className={`relative min-w-40 flex-1 ${place === "page" ? "" : "basis-full"}`}>
          <span className="sr-only">Sök bland automationer</span>
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-3" aria-hidden />
          <TextInput
            type="search"
            className="pl-8"
            placeholder={scopeBot ? "Sök namn eller uppgift" : "Sök namn, uppgift eller bot"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="automation-search"
          />
        </label>
      </div>

      {loading && items.length === 0 ? (
        <div className="flex justify-center py-8 text-text-3">
          <Spinner className="size-5" label="Laddar automationer" />
        </div>
      ) : error && items.length === 0 ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line-strong px-4 py-10 text-center" data-testid="automation-empty">
          <p className="text-[14.5px] font-medium">Inget körs av sig självt än.</p>
          <p className="mt-1 text-[13.5px] text-text-3">En rutin låter en bot göra något på ett schema, till exempel varje fredag kl. 15:00.</p>
        </div>
      ) : (
        <>
          {attention.length > 0 && (
            <section className="overflow-hidden rounded-xl border border-attention-line/70 bg-attention-soft/40" data-testid="attention-section" aria-labelledby={`att-${place}`}>
              <h2 id={`att-${place}`} className="flex items-center gap-2 px-3 pt-2.5 text-[12.5px] font-semibold tracking-wide text-attention uppercase">
                Behöver dig <span className="tabular">{attention.length}</span>
              </h2>
              <ul className="divide-y divide-attention-line/40">
                {attention.map((a) => (
                  <AttentionRow key={a.key} a={a} bot={bots.find((b) => b.id === a.botId)} compactRoutine={place === "bot" && a.kind === "routine"} onOpen={() => openItem(a)} />
                ))}
              </ul>
            </section>
          )}
          {showWeek ? (
            <WeekView items={shown} bots={bots} onOpen={(a) => openItem(a)} />
          ) : shown.length === 0 ? (
            <p className="py-6 text-center text-[13.5px] text-text-3" data-testid="automation-no-match">
              Inget matchar. Ändra filtret eller sökningen.
            </p>
          ) : (
            sections.map((s) => (
              <section key={s.id} aria-labelledby={`sec-${place}-${s.id}`} data-testid="automation-section" data-section={s.id}>
                <h2 id={`sec-${place}-${s.id}`} className="mb-1 flex items-baseline gap-2 px-1 text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">
                  {s.title}
                  <span className="tabular font-medium">{s.items.length}</span>
                  {s.hint && <span className="truncate font-normal tracking-normal normal-case">{s.hint}</span>}
                </h2>
                <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
                  {s.items.map((a) => (
                    <AutomationRow
                      key={a.key}
                      a={a}
                      bot={bots.find((b) => b.id === a.botId)}
                      compactRoutine={place === "bot" && a.kind === "routine"}
                      showBot={!scopeBot && activeGrouping !== "bot"}
                      showGroup={activeGrouping !== "own"}
                      onOpen={() => openItem(a)}
                      onEdit={a.kind === "routine" || a.source.kind === "connector" ? () => openItem(a, true) : null}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}

      <AutomationDetail
        a={open}
        bot={open ? bots.find((b) => b.id === open.botId) : undefined}
        editing={editing}
        setEditing={setEditing}
        onClose={() => {
          setOpenKey(null);
          setEditing(false);
          if (place === "page") {
            const url = new URL(window.location.href);
            if (url.searchParams.has("rutin")) {
              url.searchParams.delete("rutin");
              if (url.hash === "#slack") url.hash = "";
              window.history.replaceState(null, "", url);
            }
          }
        }}
      />
      {newRoutine && (
        <NewRoutineDialog open onOpenChange={setNewRoutine} bots={scopeBot ? [scopeBot] : bots.filter((b) => !b.archived)} initialBotId={scopeBot?.id} />
      )}
      {scopeBot && <NewEventDialog kind={newEvent} bot={scopeBot} onClose={() => setNewEvent(null)} />}
    </div>
  );
}
