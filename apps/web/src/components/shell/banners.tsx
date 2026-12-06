"use client";

import { OctagonAlert, WifiOff } from "lucide-react";
import type { ConnectionState } from "@/lib/realtime";
import { useSettings } from "@/lib/queries";

/** Shown to everyone while an admin has the emergency stop on. */
export function EmergencyBanner() {
  const { data: settings } = useSettings();
  if (!settings?.emergencyStop) return null;
  return (
    <div
      role="alert"
      data-testid="emergency-banner"
      className="flex shrink-0 items-center justify-center gap-2 bg-danger px-4 py-2 text-center text-[13px] font-medium text-white dark:text-[#1c0a0b]"
    >
      <OctagonAlert className="size-4 shrink-0" aria-hidden />
      <span>Nödstopp är aktivt. Inga bots kör några uppdrag förrän en admin stänger av nödstoppet.</span>
    </div>
  );
}

/** Only after the first connection has dropped — never on a normal page load. */
export function ConnectionBanner({ state }: { state: ConnectionState }) {
  if (state !== "reconnecting") return null;
  return (
    <div
      role="status"
      data-testid="connection-banner"
      className="flex shrink-0 items-center justify-center gap-2 border-b border-attention-line/60 bg-attention-soft px-4 py-1.5 text-[13px] text-attention"
    >
      <WifiOff className="size-3.5" aria-hidden />
      Anslutningen till Hubben bröts. Försöker igen …
    </div>
  );
}
