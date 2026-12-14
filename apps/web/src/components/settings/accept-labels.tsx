"use client";

import type { AdminConnector, ConnectorTool } from "@redaktionen/shared";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, useAdminConnectors, useMe } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";

interface Counts {
  reads: number;
  writes: number;
  forbidden: number;
}

/** What "Godta appens märkning" will do with the tools not yet reviewed (as the hub decides it). */
function countPending(tools: ConnectorTool[]): Counts {
  const out: Counts = { reads: 0, writes: 0, forbidden: 0 };
  for (const t of tools) {
    if (!t.available || t.reviewed) continue;
    if (t.forbidden) out.forbidden++;
    else if (t.toolClass === "write" || t.suggestedClass === "write") out.writes++;
    else out.reads++;
  }
  return out;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function describe(c: Counts): string {
  const parts = [];
  if (c.reads > 0) parts.push(`${plural(c.reads, "läsfunktion körs", "läsfunktioner körs")} utan att fråga`);
  if (c.writes > 0) parts.push(`${plural(c.writes, "skrivfunktion följer", "skrivfunktioner följer")} botens inställning`);
  if (c.forbidden > 0) parts.push(`${plural(c.forbidden, "funktion är spärrad", "funktioner är spärrade")} och körs aldrig`);
  return parts.length ? `${parts.join(", ")}.` : "Inget att godta.";
}

/**
 * "Godta appens märkning": every tool of the app no admin has reviewed yet gets the class the app's
 * server gives it, in one step. Shows what will happen first. Renders nothing when all is reviewed.
 */
export function AcceptLabels({ connectors }: { connectors: AdminConnector[] }) {
  const qc = useQueryClient();
  const pending = connectors.filter((c) => c.unreviewedCount > 0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const lists = useQueries({
    queries: pending.map((c) => ({
      queryKey: qk.admin.connectorTools(c.id),
      queryFn: () => api.admin.connectorTools(c.id),
      enabled: open,
    })),
  });
  const loading = lists.some((l) => l.isPending);
  const preview = lists.reduce<Counts>(
    (sum, l) => {
      const c = countPending(l.data?.tools ?? []);
      return { reads: sum.reads + c.reads, writes: sum.writes + c.writes, forbidden: sum.forbidden + c.forbidden };
    },
    { reads: 0, writes: 0, forbidden: 0 },
  );

  const accept = async () => {
    setBusy(true);
    setError(null);
    const total: Counts = { reads: 0, writes: 0, forbidden: 0 };
    try {
      for (const c of pending) {
        const res = await api.admin.acceptConnectorTools(c.id);
        total.reads += res.reads;
        total.writes += res.writes;
        total.forbidden += res.forbidden;
        qc.setQueryData(qk.admin.connectorTools(c.id), { tools: res.tools });
      }
      setDone(`Klart: ${describe(total)}`);
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: qk.admin.connectors });
      void qc.invalidateQueries({ queryKey: qk.connectors });
      void qc.invalidateQueries({ queryKey: ["tools"] });
    }
  };

  if (pending.length === 0 && !done) return null;
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="accept-labels">
      {done && (
        <p className="text-[13.5px] text-text-2" role="status" data-testid="accept-labels-done">
          {done}
        </p>
      )}
      {pending.length > 0 &&
        (open ? (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3">
            <p className="text-[13.5px]" data-testid="accept-labels-preview">
              {loading ? "Räknar funktionerna …" : describe(preview)}
            </p>
            <p className="text-xs text-text-3">
              Appens egen märkning av vad som läser och vad som ändrar används. Ändrar appen en funktion senare måste den godkännas igen.
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void accept()} disabled={busy || loading} data-testid="accept-labels-confirm">
                {busy && <Spinner className="size-3" />}
                Godta
              </Button>
              <Button size="sm" onClick={() => setOpen(false)} disabled={busy}>
                Avbryt
              </Button>
            </div>
          </div>
        ) : (
          <Button
            size="sm"
            className="self-start"
            onClick={() => {
              setDone(null);
              setOpen(true);
            }}
            data-testid="accept-labels-open"
          >
            <ShieldCheck className="size-3.5" aria-hidden />
            Godta appens märkning
          </Button>
        ))}
      <ErrorText error={error} />
    </div>
  );
}

/** The same on an app's own page, for an admin: every account slot of the app at once. */
export function AppAcceptLabels({ appId }: { appId: string }) {
  const isAdmin = useMe().data?.user.role === "admin";
  const all = useAdminConnectors(isAdmin);
  if (!isAdmin || !all.data) return null;
  const slots = all.data.filter((c) => c.appId === appId);
  const unreviewed = slots.reduce((n, c) => n + c.unreviewedCount, 0);
  if (unreviewed === 0) return null;
  return (
    <section className="rounded-xl border border-attention-line bg-surface p-3 sm:p-4" data-testid="app-accept-labels">
      <p className="text-[14px] text-text-2">
        Admin: {plural(unreviewed, "funktion", "funktioner")} i appen är inte godkända än, så botarna frågar innan de används.
      </p>
      <AcceptLabels connectors={slots} />
    </section>
  );
}
