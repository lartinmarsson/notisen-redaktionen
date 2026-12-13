"use client";

import { useSearchParams } from "next/navigation";
import { useEffect } from "react";

const REASONS: Record<string, string> = {
  denied: "Du avbröt i Slack. Tryck Anslut igen när du vill.",
  expired: "Det tog för lång tid. Tryck Anslut igen.",
  invalid_state: "Länken är redan använd eller gammal. Tryck Anslut igen.",
  missing_state: "Länken är redan använd eller gammal. Tryck Anslut igen.",
  wrong_session: "Du är inte inloggad som botens ägare i den här webbläsaren.",
  not_owner: "Bara botens ägare kan ansluta den.",
  app_in_use: "Slack-appen är redan kopplad till en annan bot.",
};

/** The end of "Anslut": a short line, and the window closes itself when it went well. */
export function SlackDone() {
  const params = useSearchParams();
  const ok = params.get("status") === "ok";
  const reason = params.get("reason") ?? "";
  useEffect(() => {
    if (!ok) return;
    const timer = setTimeout(() => window.close(), 1200);
    return () => clearTimeout(timer);
  }, [ok]);
  return (
    <div className="max-w-sm rounded-xl border border-line bg-surface p-5 text-center" role="status" data-testid="slack-done" data-ok={ok}>
      <h1 className="text-[15px] font-semibold">{ok ? "Klart! Boten finns nu i Slack." : "Det gick inte att ansluta"}</h1>
      <p className="mt-1 text-[13px] text-text-2">
        {ok ? "Du kan stänga fönstret." : (REASONS[reason] ?? "Slack eller Redaktionen svarade med ett fel. Försök igen om en stund.")}
      </p>
    </div>
  );
}
