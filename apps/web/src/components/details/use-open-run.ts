"use client";

import { usePathname, useRouter } from "next/navigation";
import { useShell } from "../shell/shell-context";

/** Opens a run in the bot's Aktivitet: in the panel when the bot is open, else by link. */
export function useOpenRun(botId: string): (runId: string) => void {
  const shell = useShell();
  const pathname = usePathname();
  const router = useRouter();
  return (runId: string) => {
    if (pathname === `/bot/${botId}`) shell.openDetails("activity", runId);
    else router.push(`/bot/${botId}?flik=aktivitet&uppdrag=${runId}`);
  };
}
