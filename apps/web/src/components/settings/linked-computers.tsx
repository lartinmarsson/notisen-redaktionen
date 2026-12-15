"use client";

import { DEVICE_CLIENT_NAMES } from "@redaktionen/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, LaptopMinimalCheck, MonitorDown, Plus, Smartphone } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";

const date = new Intl.DateTimeFormat("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function LinkedComputers() {
  const { me } = useShell();
  const path = usePathname();
  const qc = useQueryClient();
  const key = ["linked-computers", me.id];
  const [confirm, setConfirm] = useState<string | null>(null);
  const links = useQuery({ queryKey: key, queryFn: api.devices, refetchOnMount: "always", staleTime: 0 });
  const revoke = useMutation({
    mutationFn: api.revokeDevice,
    onSuccess: async () => {
      setConfirm(null);
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  const linked = links.data?.devices;
  const inBrowser = linked && !linked.some((device) => device.current);
  return (
    <section className="space-y-2" aria-label="Kopplade datorer och telefoner">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Kopplade datorer och telefoner</h3>
        {inBrowser && (
          <Link className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-line-strong px-2.5 text-[13px] font-medium hover:bg-surface-2"
            href="/koppla-app" target="_blank" rel="noopener noreferrer">
            <Plus className="size-4" aria-hidden /> Koppla dator eller iPhone
          </Link>
        )}
      </div>
      {links.isPending && <Spinner label="Hämtar enheter" />}
      {links.isError && <ErrorText error={errorMessage(links.error)} />}
      {linked?.length === 0 && <p className="text-[13px] leading-5 text-text-2">Här kan du logga ut enheter som du har kopplat med en kod från Stringer.</p>}
      {inBrowser && (
        <Link href={"/desktop?" + new URLSearchParams({ returnTo: path + "?installningar=allmant" })}
          target="_blank" rel="noopener noreferrer" prefetch={false}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg text-[13.5px] font-medium text-accent-text hover:underline">
          <MonitorDown className="size-4" aria-hidden /> Ladda ner till desktop
          <span className="sr-only">(öppnas i ny flik)</span>
        </Link>
      )}
      {linked?.map((device) => {
        const name = "Stringer för " + DEVICE_CLIENT_NAMES[device.client];
        const phone = device.client === "ios";
        const Icon = phone ? Smartphone : device.current ? LaptopMinimalCheck : Laptop;
        return (
          <div key={device.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3" data-testid="linked-computer">
            <Icon className="size-5 shrink-0 text-text-2" aria-hidden />
            <div className="min-w-[140px] flex-1">
              <p className="text-sm font-medium">{name}</p>
              <p className="text-xs text-text-2">Kopplad {date.format(new Date(device.createdAt))}</p>
            </div>
            {device.current ? <span className="text-xs text-ok">{phone ? "Den här telefonen" : "Den här datorn"}</span> : confirm === device.id ? (
              <div className="flex w-full flex-wrap items-center gap-2">
                <p className="w-full text-[13px]">Logga ut den här {phone ? "telefonen" : "datorn"} från ditt konto?</p>
                <Button size="sm" disabled={revoke.isPending} onClick={() => setConfirm(null)}>Avbryt</Button>
                <Button size="sm" variant="danger" disabled={revoke.isPending} onClick={() => revoke.mutate(device.id)}>Logga ut {phone ? "telefonen" : "datorn"}</Button>
              </div>
            ) : (
              <Button size="sm" disabled={revoke.isPending} onClick={() => { revoke.reset(); setConfirm(device.id); }}>Logga ut</Button>
            )}
          </div>
        );
      })}
      {revoke.isError && <ErrorText error={errorMessage(revoke.error)} />}
    </section>
  );
}
