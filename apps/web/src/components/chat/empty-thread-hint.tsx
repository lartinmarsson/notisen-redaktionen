import type { Bot } from "@redaktionen/shared";
import { ArrowUpRight, ListChecks, NotebookPen, Search } from "lucide-react";
import { BotAvatar } from "../ui/avatar";
import { botTemplates } from "../bot-competencies";

const starters = [
  { Icon: Search, title: "Gör research", hint: "Jämför källor och lyft det viktigaste", prompt: "Jämför aktuella källor och länka till dem. Vad vet vi om " },
  { Icon: NotebookPen, title: "Skriv ett utkast", hint: "Börja med en text att arbeta vidare med", prompt: "Skriv ett kort utkast med rubrik och ingress. Utgå från " },
  { Icon: ListChecks, title: "Planera ett uppdrag", hint: "Dela upp arbetet och föreslå nästa steg", prompt: "Gör en plan med prioriteringar och nästa steg. Målet är att " },
];

export function EmptyThreadHint({ bot, onPick }: { bot: Bot; onPick: (prompt: string) => void }) {
  const tailored = (bot.competencies ?? []).map((id) => {
    const { icon: Icon, starter: title, hint, prompt } = botTemplates[id];
    return { Icon, title, hint, prompt };
  });
  const suggestions = [...tailored, ...starters.slice(0, Math.max(0, 3 - tailored.length))];
  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center py-4 text-center sm:pt-[clamp(16px,9vh,112px)]
      [@media(max-height:740px)]:py-0 [@media(max-height:600px)]:-mt-4 [@media(max-height:600px)]:-mb-6" data-testid="empty-thread-hint">
      {/* Short screens already show this avatar in the floating header. Keep the full name and actions in view. */}
      <BotAvatar avatar={bot.avatar} size={60} className="[@media(max-height:740px)]:hidden" />
      <h2 className="mt-4 text-xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl [@media(max-height:740px)]:mt-0 [@media(max-height:740px)]:text-lg">{bot.name} är redo</h2>
      <p className="mt-2 text-sm leading-relaxed text-text-2 [@media(max-height:600px)]:sr-only">Skriv ett meddelande eller välj ett förslag och fyll i detaljerna.</p>
      <div className="mt-6 grid w-full gap-2.5 [@media(max-height:740px)]:mt-2 [@media(max-height:740px)]:gap-1.5 sm:[@media(max-height:520px)]:grid-cols-3">
        {suggestions.map(({ Icon, title, hint, prompt }) => (
          <button key={title} type="button" onClick={() => onPick(prompt)}
            className="group flex min-h-11 items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-left transition-shadow hover:border-line-strong hover:shadow-card
              [@media(max-height:740px)]:px-3 [@media(max-height:740px)]:py-1 sm:[@media(max-height:520px)]:gap-1.5 sm:[@media(max-height:520px)]:px-2">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text [@media(max-height:600px)]:size-8 sm:[@media(max-height:520px)]:size-6">
              <Icon className="size-[18px]" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block text-[15px] font-medium sm:[@media(max-height:520px)]:text-[13px] sm:[@media(max-height:520px)]:leading-4">{title}</span>
              <span className="block text-[13px] leading-snug text-text-2 [@media(max-height:600px)]:sr-only">{hint}</span>
            </span>
            <ArrowUpRight aria-hidden className="size-4 shrink-0 text-text-3 group-hover:text-accent-text sm:[@media(max-height:520px)]:hidden" />
          </button>
        ))}
      </div>
    </div>
  );
}
