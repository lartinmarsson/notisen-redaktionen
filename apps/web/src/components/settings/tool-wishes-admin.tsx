"use client";

import type { ToolWish } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Wrench } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { upsertToolWish, useToolWishes } from "@/lib/improvement-queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";

const CLOSED: Record<Exclude<ToolWish["status"], "open">, string> = { done: "Klar", withdrawn: "Återtagen" };

/**
 * Önskade verktyg (L-05): tools a bot's weekly reflection found missing and its owner sent on.
 * Open ones first with "Klar"; handled and withdrawn ones on demand.
 */
export function ToolWishesAdmin() {
  const wishes = useToolWishes(true);
  const [showClosed, setShowClosed] = useState(false);
  return (
    <section className="flex flex-col gap-2" data-testid="tool-wishes-admin" aria-labelledby="tool-wishes-title">
      <h3 id="tool-wishes-title" className="text-[14.5px] font-semibold">
        Önskade verktyg
      </h3>
      <p className="text-[13px] text-text-3">Verktyg som en bot har saknat och som dess ägare skickat vidare. Markera Klar när det finns.</p>
      {wishes.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : wishes.error ? (
        <ErrorText error={errorMessage(wishes.error)} />
      ) : (
        (() => {
          const open = wishes.data.filter((w) => w.status === "open");
          const closed = wishes.data.filter((w) => w.status !== "open");
          return (
            <>
              {open.length === 0 ? (
                <p className="text-[13.5px] text-text-3" data-testid="tool-wishes-empty">
                  Inga önskade verktyg väntar.
                </p>
              ) : (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {open.map((w) => (
                    <WishRow key={w.id} wish={w} />
                  ))}
                </ul>
              )}
              {closed.length > 0 && (
                <button type="button" className="self-start text-[13px] font-medium text-accent-text hover:underline" onClick={() => setShowClosed(!showClosed)} data-testid="tool-wishes-closed-toggle">
                  {showClosed ? "Dölj klara" : `Visa klara och återtagna (${closed.length})`}
                </button>
              )}
              {showClosed && closed.length > 0 && (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {closed.map((w) => (
                    <WishRow key={w.id} wish={w} />
                  ))}
                </ul>
              )}
            </>
          );
        })()
      )}
    </section>
  );
}

function WishRow({ wish }: { wish: ToolWish }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = async () => {
    setBusy(true);
    setError(null);
    try {
      upsertToolWish(qc, (await api.admin.toolWishDone(wish.id)).wish);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex items-start gap-3 px-3 py-2" data-testid="tool-wish-row" data-status={wish.status} data-wish-id={wish.id}>
      <Wrench className="mt-0.5 size-3.5 shrink-0 text-text-3" aria-hidden />
      <div className="min-w-0 flex-1 text-[13.5px]">
        <p className="font-medium">{wish.tool}</p>
        <p className="text-text-2 [overflow-wrap:anywhere]">{wish.why}</p>
        <p className="text-[12.5px] text-text-3">
          {wish.botName} ({wish.ownerName}) · {formatWhen(wish.createdAt)}
        </p>
        <ErrorText error={error} />
      </div>
      {wish.status === "open" ? (
        <Button size="sm" disabled={busy} onClick={() => void done()} data-testid="tool-wish-done">
          <Check className="size-3.5" aria-hidden />
          Klar
        </Button>
      ) : (
        <span className="shrink-0 text-[12.5px] text-text-3">{CLOSED[wish.status]}</span>
      )}
    </li>
  );
}
