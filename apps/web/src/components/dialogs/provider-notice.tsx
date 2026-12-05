"use client";

import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";

const key = (userId: string) => `redaktionen:provider-notice:${userId}`;

export const PROVIDER_NOTICE =
  "Det du skriver till en bot skickas också till den modelleverantör som boten använder (till exempel OpenAI eller xAI). Skriv inte sådant du inte vill att leverantören ska få se.";

/** Shown once per person and browser on first use; the same text stays under Inställningar → Allmänt. */
export function ProviderNotice({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (localStorage.getItem(key(userId)) !== "1") setOpen(true);
  }, [userId]);
  const accept = () => {
    localStorage.setItem(key(userId), "1");
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && accept()} title="Innan du börjar">
      <div className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed text-text-2">{PROVIDER_NOTICE}</p>
        <p className="text-sm leading-relaxed text-text-2">
          Varje bot frågar dig innan den gör något som inte går att ångra, och allt den minns kan du se och ändra.
        </p>
        <div className="flex justify-end">
          <Button variant="primary" onClick={accept} autoFocus>
            Jag förstår
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
