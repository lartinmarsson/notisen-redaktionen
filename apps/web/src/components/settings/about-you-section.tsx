"use client";

import { useState } from "react";
import type { MemoryNote, MemoryState } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { useBots, useMemory, useOrphanedMemory } from "@/lib/queries";
import { MemoryList } from "../details/memory-list";
import { Button } from "../ui/button";
import { ErrorText, Select } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";
import { ImportMemoryDialog } from "./import-memory-dialog";

function UnassignedMemories() {
  type State = Exclude<MemoryState, "active">;
  const [state, setState] = useState<State>("archived");
  const notes = useOrphanedMemory(state);
  const bots = useBots();
  const qc = useQueryClient();
  const toast = useToast();
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const destinations = bots.data?.filter((bot) => !bot.archived) ?? [];
  const destination = destinations.find((bot) => bot.id === target);
  const restore = async (note: MemoryNote) => {
    if (!destination) return;
    setBusy(true);
    try {
      await api.updateMemory(note.id, {
        action: "restore", scope: "bot", botId: destination.id, expectedUpdatedAt: note.updatedAt,
      });
      await qc.invalidateQueries({ queryKey: ["memory"] });
      toast.info("Minnet finns nu hos " + destination.name + ".");
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 space-y-3">
      <p className="text-xs leading-relaxed text-text-3">
        Här finns minnen från bots och sektioner som inte längre tillhör dig. Välj ett minne i taget.
        Bara den bot du väljer får tillgång till det.
      </p>
      <Select aria-label="Visa minnen utan bot eller sektion" value={state} disabled={busy}
        onChange={(e) => setState(e.target.value as State)}>
        <option value="archived">Arkiv</option>
        <option value="trash">Papperskorg</option>
        <option value="history">Historik</option>
      </Select>
      {notes.isPending || bots.isPending ? (
        <Spinner label="Hämtar minnen" />
      ) : notes.error || bots.error ? (
        <ErrorText error={errorMessage(notes.error ?? bots.error)} />
      ) : !notes.data.length ? (
        <p className="text-xs text-text-3">Inga minnen utan bot eller sektion i den här vyn.</p>
      ) : (
        <>
          <Select aria-label="Återställ till bot" value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
            <option value="">{destinations.length ? "Välj bot" : "Skapa en bot först"}</option>
            {destinations.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </Select>
          <ul className="divide-y divide-line">
            {notes.data.map((note) => (
              <li className="space-y-2 py-3" key={note.id}>
                <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
                <p className="text-xs text-text-3">
                  {note.protected && "Kärnregel · "}{formatWhen(note.updatedAt)}
                  {note.expiresAt && Date.parse(note.expiresAt) <= Date.now() && " · Slutdatumet tas bort"}
                </p>
                <Button size="sm" disabled={busy || !destination} onClick={() => void restore(note)}>
                  {state === "history" ? "Återställ som kopia" : "Återställ"}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** User-level memory: facts about you that all your bots share. */
export function AboutYouSection() {
  const memory = useMemory(null);
  const bots = useBots();
  const [importing, setImporting] = useState(false);
  const [recovering, setRecovering] = useState(false);
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <p className="text-[13.5px] leading-relaxed text-text-2">
        Alla dina bots kan använda de här minnena. Arbetsinstruktioner för en enda bot hör hemma under Botens egna i Kunskap.
      </p>
      <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
        <span className="text-[13.5px]">Importera minne från en annan AI-assistent</span>
        <Button size="sm" onClick={() => setImporting(true)} data-testid="import-memory-open">
          Importera
        </Button>
      </div>
      <ImportMemoryDialog open={importing} onOpenChange={setImporting} />
      <details className="rounded-lg border border-line px-3 py-2.5" onToggle={(e) => setRecovering(e.currentTarget.open)}>
        <summary className="cursor-pointer text-[13.5px] text-text-2">Minnen utan bot eller sektion</summary>
        {recovering && <UnassignedMemories />}
      </details>
      {memory.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : memory.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(memory.error)}</p>
      ) : (
        <MemoryList
          notes={memory.data.filter((n) => n.scope === "user")}
          sourceBots={bots.data ?? []}
          empty="Inget sparat om dig ännu. Här kan till exempel din yrkesroll stå."
          testId="memory-about-you"
        />
      )}
    </div>
  );
}
