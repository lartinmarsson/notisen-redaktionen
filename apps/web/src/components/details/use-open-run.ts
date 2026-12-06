"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext } from "react";
import { useShell } from "../shell/shell-context";

/** Set by a sheet that shows run links (an automation's details): it closes when a run is opened. */
export const OpenRunDone = createContext<(() => void) | null>(null);

/** Opens a run in the bot's Aktivitet: in the panel when the bot is open, else by link. */
export function useOpenRun(botId: string): (runId: string) => void {
  const shell = useShell();
  const pathname = usePathname();
  const router = useRouter();
  const done = useContext(OpenRunDone);
  return (runId: string) => {
    if (pathname === `/bot/${botId}`) shell.openDetails("activity", runId);
    else router.push(`/bot/${botId}?flik=aktivitet&uppdrag=${runId}`);
    done?.();
  };
}
