"use client";

import type { Bot, MemoryNote, MemoryScope, MemoryState } from "@redaktionen/shared";
import { GraduationCap, Plus, Search, Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { errorMessage } from "@/lib/api";
import { useBots, useMemory, useSections, useUpdateBot } from "@/lib/queries";
import { SkillsSection } from "../skills/skills-section";
import { Button } from "../ui/button";
import { ErrorText, Select, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { MemoryEditor, MemoryList, scopeLabels } from "./memory-list";

const VIEWS: { value: MemoryState; label: string }[] = [
  { value: "active", label: "Aktiva" },
  { value: "archived", label: "Arkiv" },
  { value: "trash", label: "Papperskorg" },
  { value: "history", label: "Historik" },
];

const descriptions: Record<MemoryState, string> = {
  active: "",
  archived: "Arkiverade och utgångna minnen används inte. Du kan återställa dem här.",
  trash: "Borttagna minnen används inte. Du kan återställa dem i 30 dagar.",
  history: "Tidigare versioner. Återställ som kopia om du vill behålla båda versionerna.",
};

function SmartMemory({ bot }: { bot: Bot }) {
  const update = useUpdateBot(bot.id);
  return (
    <div className="space-y-1.5 rounded-xl border border-line bg-surface px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 text-accent" aria-hidden />
        <label htmlFor="smart-memory" className="flex-1 text-[13.5px] font-medium">Smart minne</label>
        <span className="text-xs text-text-3">Pilot</span>
        <Switch id="smart-memory" label="Smart minne" checked={bot.smartMemory} disabled={update.isPending}
          onCheckedChange={(smartMemory) => update.mutate({ smartMemory })} />
      </div>
      <p className="text-xs leading-relaxed text-text-3">
        Smart minne väljer relevanta minnen för uppgiften.
        Arbetsinstruktioner stannar som standard mellan dig och {bot.name}.
        Du väljer om fler av dina bots ska få använda dem.
      </p>
      <details className="text-xs leading-relaxed text-text-2">
        <summary className="cursor-pointer font-medium hover:text-text">Vem kan använda mina minnen?</summary>
        <dl className="mt-1.5 space-y-1">
          <div><dt className="inline font-medium text-text">Botens egna</dt> <dd className="inline">gäller bara {bot.name}.</dd></div>
          <div><dt className="inline font-medium text-text">Sektionen</dt> <dd className="inline">gäller dina bots i samma sektion.</dd></div>
          <div><dt className="inline font-medium text-text">Om dig</dt> <dd className="inline">är uppgifter om dig, som namn och yrkesroll, som alla dina bots får använda.</dd></div>
          <div><dt className="inline font-medium text-text">Företaget</dt> <dd className="inline">är gemensamma fakta och regler för alla dina bots. Dina kollegors bots får inte tillgång till dem.</dd></div>
        </dl>
        <p className="mt-2">Välj Ändra för att byta vem minnet gäller för. Automatiskt sparande styr du i Inställningar.</p>
      </details>
      <ErrorText error={update.error ? errorMessage(update.error) : null} />
    </div>
  );
}

function MemoryBrowser({ bot }: { bot: Bot }) {
  const [state, setState] = useState<MemoryState>("active");
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<MemoryScope | "all">("all");
  const [filter, setFilter] = useState("all");
  const [adding, setAdding] = useState(false);
  const memory = useMemory(bot.id, state, bot.sectionId);
  const bots = useBots();
  const sections = useSections();
  const audience = {
    bot,
    bots: bots.data ?? [bot],
    section: sections.data?.find((s) => s.id === bot.sectionId)?.name,
  };
  const notes = memory.data ?? [];
  const query = search.trim().toLocaleLowerCase("sv");
  const reset = () => {
    setSearch("");
    setScope("all");
    setFilter("all");
  };
  const matches = (n: MemoryNote) => {
    if (scope !== "all" && scope !== n.scope) return false;
    if (filter === "protected" && !n.protected) return false;
    if (filter === "expires" && !n.expiresAt) return false;
    if (filter === "auto" && n.createdBy !== "auto") return false;
    return !query || [n.text, n.sourceExcerpt, n.reason, scopeLabels[n.scope],
      audience.bots.find((b) => b.id === n.createdByBotId)?.name]
      .some((value) => value?.toLocaleLowerCase("sv").includes(query));
  };
  const visible = notes.filter(matches).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const filtered = !!query || scope !== "all" || filter !== "all";
  return (
    <section className="flex min-w-0 flex-col gap-2.5" data-testid="memory-browser">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-semibold">Minnen</h3>
        <Button size="sm" variant="primary" onClick={() => setAdding(true)} disabled={adding} data-testid="memory-new">
          <Plus className="size-3.5" aria-hidden /> Nytt minne
        </Button>
      </div>
      {adding && <MemoryEditor audience={audience} onCancel={() => setAdding(false)} onSaved={() => {
        setAdding(false);
        setState("active");
        reset();
      }} />}
      <Segmented label="Minnesvy" value={state} options={VIEWS} onChange={(v) => { setState(v); reset(); }}
        className="w-full [&>button]:flex-1 [&>button]:px-1 [&>button]:text-xs" />
      {descriptions[state] && <p className="text-xs leading-relaxed text-text-3">{descriptions[state]}</p>}
      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-text-3" aria-hidden />
        <TextInput className="pl-9" type="search" aria-label="Sök i minnen" placeholder="Sök i minnen och källor"
          value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Select className="px-2 text-[13px]" aria-label="Filtrera efter räckvidd" value={scope}
          onChange={(e) => setScope(e.target.value as MemoryScope | "all")}>
          <option value="all">Alla ({notes.length})</option>
          {Object.entries(scopeLabels).map(([key, label]) => (
            <option key={key} value={key}>{label} ({notes.filter((n) => n.scope === key).length})</option>
          ))}
        </Select>
        <Select className="px-2 text-[13px]" aria-label="Filtrera minnen" value={filter}
          onChange={(e) => setFilter(e.target.value)}>
          <option value="all">Alla typer</option>
          <option value="protected">Kärnregler ({notes.filter((n) => n.protected).length})</option>
          <option value="expires">Tidsbegränsade</option>
          <option value="auto">Automatiska</option>
        </Select>
      </div>
      {memory.isPending ? (
        <Spinner className="mx-auto my-4" label="Laddar minnet" />
      ) : memory.error ? (
        <ErrorText error={errorMessage(memory.error)} />
      ) : (
        <>
          <div className="flex items-center justify-between text-xs text-text-3">
            <span aria-live="polite">{visible.length} av {notes.length} · Senast ändrade först</span>
            {filtered && <button type="button" className="font-medium text-accent" onClick={reset}>Rensa filter</button>}
          </div>
          <MemoryList notes={visible} state={state} audience={audience} testId="memory-results"
            empty={filtered ? "Inga matchande minnen." : state === "active" ? "Inga minnen än. Lägg till ett med Nytt minne." : "Här är det tomt."} />
        </>
      )}
    </section>
  );
}

export function MemoryTab({ bot }: { bot: Bot }) {
  const skills = useRef<HTMLDivElement>(null);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Kunskap</h2>
        <Button variant="ghost" size="sm" onClick={() => {
          skills.current?.focus({ preventScroll: true });
          skills.current?.scrollIntoView({ block: "start" });
        }}>
          <GraduationCap className="size-4" aria-hidden /> Färdigheter
        </Button>
      </div>
      <SmartMemory bot={bot} />
      <MemoryBrowser key={bot.id + (bot.sectionId ?? "")} bot={bot} />
      <div ref={skills} tabIndex={-1} className="border-t border-line pt-4">
        <SkillsSection bot={bot} />
      </div>
    </div>
  );
}
