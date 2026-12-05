import type { Bot } from "@redaktionen/shared";
import { BotAvatar } from "../ui/avatar";

/** What to tell a new bot first, as in Grok Bot's empty thread. */
export function EmptyThreadHint({ bot }: { bot: Bot }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-12 text-center" data-testid="empty-thread-hint">
      <BotAvatar avatar={bot.avatar} size={52} />
      <h2 className="text-lg font-semibold">{bot.name} är redo</h2>
      <p className="text-sm leading-relaxed text-text-2">Börja med att berätta för {bot.name}:</p>
      <ul className="flex flex-col gap-2 text-left text-sm leading-relaxed text-text-2">
        <li>
          <span className="font-medium text-text">Vilket jobb den ska göra</span> – till exempel bevaka ett område,
          skriva utkast eller hålla koll på inkorgen.
        </li>
        <li>
          <span className="font-medium text-text">Vilka källor den ska använda</span> – sajter, filer eller personer
          den ska utgå från.
        </li>
        <li>
          <span className="font-medium text-text">När den måste fråga dig först</span> – den frågar alltid innan den
          skickar, betalar, signerar eller raderar något.
        </li>
      </ul>
    </div>
  );
}
