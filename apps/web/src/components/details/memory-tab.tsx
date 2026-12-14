"use client";

import type { Bot } from "@redaktionen/shared";
import { errorMessage } from "@/lib/api";
import { useMemory } from "@/lib/queries";
import { Spinner } from "../ui/spinner";
import { SkillsSection } from "../skills/skills-section";
import { MemoryList } from "./memory-list";

export function MemoryTab({ bot }: { bot: Bot }) {
  const memory = useMemory(bot.id);
  if (memory.isPending) {
    return (
      <div className="flex justify-center py-6 text-text-3">
        <Spinner label="Laddar minnet" />
      </div>
    );
  }
  if (memory.error) return <p role="alert" className="text-sm text-danger">{errorMessage(memory.error)}</p>;
  const about = memory.data.filter((n) => n.scope === "user");
  const own = memory.data.filter((n) => n.scope === "bot");
  return (
    <div className="flex flex-col gap-6">
      <SkillsSection bot={bot} />
      <p className="text-[13px] leading-relaxed text-text-2">
        Boten skriver bara ner sådant du själv har skrivit, och varje anteckning visar varifrån den kommer.
      </p>
      <section>
        <h3 className="text-[13.5px] font-semibold">Om dig</h3>
        <p className="text-xs text-text-3">Delas av alla dina bots.</p>
        <MemoryList notes={about} empty="Inget sparat om dig ännu." testId="memory-user" />
      </section>
      <section>
        <h3 className="text-[13.5px] font-semibold">Botens eget minne</h3>
        <p className="text-xs text-text-3">Bara {bot.name} ser det här.</p>
        <MemoryList notes={own} empty={`${bot.name} har inte sparat något eget ännu.`} testId="memory-bot" />
      </section>
    </div>
  );
}
