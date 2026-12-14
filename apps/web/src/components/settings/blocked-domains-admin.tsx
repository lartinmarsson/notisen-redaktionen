"use client";

import type { BlockedDomainsResponse } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useBlockedDomains } from "@/lib/browser-queries";
import { formatWhen } from "@/lib/format";
import { qk, refresh } from "@/lib/queries";
import { Button, IconButton } from "../ui/button";
import { ErrorText, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";

/** Admin: domains no bot's browser may reach, for everyone (the domain and its subdomains). */
export function BlockedDomainsAdmin() {
  const qc = useQueryClient();
  const list = useBlockedDomains();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.blockDomain(draft.trim());
      qc.setQueryData<BlockedDomainsResponse>(qk.admin.blockedDomains, (old) =>
        old
          ? { domains: [...old.domains.filter((d) => d.id !== res.domain.id), res.domain].sort((a, b) => a.domain.localeCompare(b.domain)) }
          : old,
      );
      setDraft("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.admin.unblockDomain(id);
      qc.setQueryData<BlockedDomainsResponse>(qk.admin.blockedDomains, (old) =>
        old ? { domains: old.domains.filter((d) => d.id !== id) } : old,
      );
    } catch (err) {
      setError(errorMessage(err));
      void refresh(qc, { queryKey: qk.admin.blockedDomains });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="blocked-domains-title" data-testid="blocked-domains">
      <div>
        <h3 id="blocked-domains-title" className="text-[14.5px] font-semibold">
          Spärrade domäner för webbläsaren
        </h3>
        <p className="mt-0.5 text-[13.5px] text-text-2">
          Ingen bot kan öppna en spärrad domän eller dess underdomäner, och ingen sida kan hämta något därifrån. Gäller alla bots, även
          på tillåtna sajter.
        </p>
      </div>
      <form className="flex max-w-md gap-2" onSubmit={(e) => void add(e)}>
        <label htmlFor="blocked-domain" className="sr-only">
          Domän att spärra
        </label>
        <TextInput
          id="blocked-domain"
          placeholder="t.ex. bank.se"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          autoComplete="off"
          data-testid="blocked-domain-input"
        />
        <Button type="submit" disabled={busy || !draft.trim()} data-testid="blocked-domain-add">
          <Ban className="size-3.5" aria-hidden />
          Spärra
        </Button>
      </form>
      <ErrorText error={error} />
      {list.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : list.error ? (
        <ErrorText error={errorMessage(list.error)} />
      ) : list.data.length === 0 ? (
        <p className="text-[13px] text-text-3">Inga domäner är spärrade.</p>
      ) : (
        <ul className="flex max-w-md flex-col divide-y divide-line rounded-lg border border-line" aria-label="Spärrade domäner">
          {list.data.map((d) => (
            <li key={d.id} className="flex items-center gap-2 px-3 py-2" data-testid="blocked-domain" data-domain={d.domain}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{d.domain}</span>
                <span className="block text-xs text-text-3">Spärrad {formatWhen(d.createdAt)}</span>
              </span>
              <IconButton size="sm" label={`Ta bort spärren för ${d.domain}`} disabled={busy} onClick={() => void remove(d.id)}>
                <Trash2 className="size-3.5" aria-hidden />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
