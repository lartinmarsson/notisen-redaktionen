"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { useMemory } from "@/lib/queries";
import { MemoryList } from "../details/memory-list";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { ImportMemoryDialog } from "./import-memory-dialog";

/** User-level memory: facts about you that all your bots share. */
export function AboutYouSection() {
  const memory = useMemory(null);
  const [importing, setImporting] = useState(false);
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <p className="text-[13.5px] leading-relaxed text-text-2">
        Det här vet dina bots om dig. Allt kommer från något du själv har skrivit; du kan ändra eller radera varje
        anteckning.
      </p>
      <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
        <span className="text-[13.5px]">Importera minne från en annan AI-assistent</span>
        <Button size="sm" onClick={() => setImporting(true)} data-testid="import-memory-open">
          Importera
        </Button>
      </div>
      <ImportMemoryDialog open={importing} onOpenChange={setImporting} />
      {memory.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : memory.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(memory.error)}</p>
      ) : (
        <MemoryList
          notes={memory.data.filter((n) => n.scope === "user")}
          empty="Inget sparat om dig ännu. Skriv till exempel ”kom ihåg att jag föredrar korta svar” till en bot."
          testId="memory-about-you"
        />
      )}
    </div>
  );
}
