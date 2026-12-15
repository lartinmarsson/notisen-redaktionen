"use client";

import { BotCompetencySchema, type BotCompetency } from "@redaktionen/shared";
import { BriefcaseBusiness, Inbox, Newspaper, Radar, Search } from "lucide-react";

/** Template wording becomes the owner's editable draft. The checkboxes remain independent. */
export const botTemplates = {
  editor: {
    name: "Nyhetsredaktör", icon: Newspaper,
    hint: "Prioritera nyheter och föreslå vinklar.",
    starter: "Hitta en lokal vinkel",
    prompt: "Föreslå en lokal nyhetsvinkel, en rubrik och tre frågor att följa upp. Utgå från ",
    area: "Nyhetsvärdering och lokal journalistik",
    instructions: "Välj ut de viktigaste lokala nyheterna. Föreslå rubrik, vinkel och vilken tidning varje nyhet passar. Ange vad som är bekräftat och vad vi behöver kontrollera före publicering.",
  },
  inbox: {
    name: "Tipsredaktör", icon: Inbox,
    hint: "Värdera tips och skydda tipsaren.",
    starter: "Bedöm ett tips",
    prompt: "Bedöm nyhetsvärdet, föreslå en lokal vinkel och ange vad som behöver verifieras. Skydda tipsarens identitet. Här är tipset\n\n",
    area: "Inkommande nyhetstips",
    instructions: "Bedöm tips efter nyhetsvärde, aktualitet och lokal betydelse. Sammanfatta de starkaste med ort, tänkbar vinkel och nästa kontroll. Skydda tipsarens identitet. Skicka inga svar eller vidarebefordringar.",
  },
  reporter: {
    name: "Grävande reporter", icon: Search,
    hint: "Jämför källor och granska samband.",
    starter: "Undersök ett samband",
    prompt: "Jämför källorna, gör en tidslinje och skilj bekräftade samband från hypoteser. Jag vill undersöka ",
    area: "Granskning och fördjupning",
    instructions: "Leta efter samband i beslut, dokument och tidigare rapportering. Bygg en tidslinje med källor. Redovisa belägg, alternativa förklaringar och vilken uppgift som bör granskas härnäst.",
  },
  monitor: {
    name: "Nyhetsbevakare", icon: Radar,
    hint: "Upptäck nya beslut och besked.",
    starter: "Granska ett nytt besked",
    prompt: "Sammanfatta vad som har ändrats och vilka som berörs. Länka till beslutet och ange datum. Utgå från ",
    area: "Myndigheter och offentliga beslut",
    instructions: "Följ de källor jag väljer. Lyft nya beslut och ändringar som påverkar läsarna. Ange datum, ort, konsekvens och länk till originalet. Slå ihop dubbletter och redovisa olästa källor.",
  },
  operations: {
    name: "Operativ chef", icon: BriefcaseBusiness,
    hint: "Hitta hinder och föreslå ansvariga.",
    starter: "Hitta flaskhalsar",
    prompt: "Gå igenom tillgängliga underlag. Vilka uppgifter har fastnat och vad behöver jag besluta om? Fokusera på ",
    area: "Arbetsfördelning och uppföljning",
    instructions: "Identifiera uppgifter som fastnat, dubbelarbete och luckor i bemanningen. Prioritera högst tre förbättringar. Föreslå ansvarig, tidsram och hur vi mäter effekten. Invänta beslut innan arbetet ändras.",
  },
} as const;

export function CompetencyPicker({ value, onChange, disabled, hideLegend }: {
  value: BotCompetency[];
  onChange: (selected: BotCompetency[]) => void;
  disabled?: boolean;
  hideLegend?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className={hideLegend ? "sr-only" : "mb-1.5 text-[13.5px] font-medium"}>
        Kompetenser <span className="ml-1 text-xs font-normal text-text-3">{value.length ? (value.length === 1 ? "1 vald" : value.length + " valda") : "Valfritt"}</span>
      </legend>
      <div className="divide-y divide-line rounded-xl border border-line">
        {BotCompetencySchema.options.map((id) => {
          const { name, hint } = botTemplates[id];
          return (
            <label key={id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 first:rounded-t-xl last:rounded-b-xl hover:bg-surface-2 has-checked:bg-accent/5">
              <input type="checkbox" aria-label={name} checked={value.includes(id)} className="size-4 shrink-0 accent-accent"
                onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((other) => other !== id))} />
              <span className="min-w-0">
                <span className="block text-[13px] leading-5 font-medium">{name}</span>
                <span className="block text-xs leading-4 text-text-2">{hint}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
