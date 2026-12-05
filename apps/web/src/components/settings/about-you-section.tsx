"use client";

import { errorMessage } from "@/lib/api";
import { useMemory } from "@/lib/queries";
import { MemoryList } from "../details/memory-list";
import { Spinner } from "../ui/spinner";

/** User-level memory: facts about you that all your bots share. */
export function AboutYouSection() {
  const memory = useMemory(null);
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <p className="text-[13px] leading-relaxed text-text-2">
        Det här vet dina bots om dig. Allt kommer från något du själv har skrivit; du kan ändra eller radera varje
        anteckning.
      </p>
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
