"use client";

import type { Substitute } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { UserRoundCheck } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { useBots, useUsers } from "@/lib/queries";
import { removeSubstitute, stockholmToday, storeSubstitute, substitutePeriod, useSubstituteApprovals, useSubstitutes } from "@/lib/team-queries";
import { ApprovalCard } from "../chat/approval-card";
import { useShell } from "../shell/shell-context";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";

/**
 * Inställningar → Ersättare (everyone, G-04): someone who may decide your bots' approval cards while you are
 * away, for all your bots or one, always or between two days. And the people who chose you.
 */
export function SubstitutesSection() {
  const subs = useSubstitutes();
  const [editing, setEditing] = useState<Substitute | "new" | null>(null);
  const forMe = subs.data?.forMe ?? [];
  const decided = useSubstituteApprovals("decided", forMe.length > 0);

  if (subs.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (subs.error) return <ErrorText error={errorMessage(subs.error)} />;

  const mine = subs.data.mine.slice().sort((a, b) => (a.botId === null ? -1 : b.botId === null ? 1 : (a.botName ?? "").localeCompare(b.botName ?? "", "sv")));

  return (
    <div className="flex flex-col gap-8" data-testid="substitutes-section">
      <section className="flex flex-col gap-3">
        <div className="flex max-w-xl flex-col gap-2 text-[13.5px] text-text-2" data-testid="substitutes-intro">
          <p>
            En ersättare kan besluta om dina botars godkännandekort när du inte är på plats, till exempel under en semester. Korten kommer
            till er båda, och den som svarar först bestämmer.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>Ersättaren kan tillåta ett kort en gång (också med ändrade uppgifter) eller neka det, men aldrig välja ”Tillåt alltid”. Regler bestämmer du själv.</li>
            <li>Ersättaren ser bara själva kortet: vad boten vill göra och med vilka uppgifter. Inte botens chatt, minne eller andra uppdrag.</li>
            <li>Kort om webbläsaren, valvet eller botens minne, och frågor om tillstånd från kollegors bots, går bara till dig.</li>
          </ul>
        </div>

        {mine.length > 0 && (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line" data-testid="substitutes-mine">
            {mine.map((s) => (
              <SubstituteRow key={s.id} substitute={s} onEdit={() => setEditing(s)} />
            ))}
          </ul>
        )}
        {mine.length === 0 && editing === null && (
          <p className="text-[13.5px] text-text-3" data-testid="substitutes-none">
            Du har ingen ersättare. Korten väntar på dig tills du svarar.
          </p>
        )}
        {editing === null ? (
          <Button size="sm" className="self-start" onClick={() => setEditing("new")} data-testid="substitute-add">
            <UserRoundCheck className="size-3.5" aria-hidden />
            Välj ersättare
          </Button>
        ) : (
          <SubstituteForm key={editing === "new" ? "new" : editing.id} current={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
        )}
      </section>

      {forMe.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="substitutes-for-me">
          <h3 className="text-[14px] font-semibold">Du är ersättare för</h3>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
            {forMe.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3" data-testid="substitute-for-me-row" data-owner-name={s.ownerName}>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-medium">{s.ownerName}</span>
                  <span className="block text-xs text-text-3">
                    {s.botName ? `Boten ${s.botName}` : "Alla hens bots"} · {substitutePeriod(s)}
                  </span>
                </span>
                <ActiveBadge substitute={s} />
              </li>
            ))}
          </ul>
          <p className="text-xs text-text-3">Korten du kan besluta om kommer i Väntar på dig, märkta med vems de är.</p>
        </section>
      )}

      {forMe.length > 0 && (decided.data?.length ?? 0) > 0 && (
        <section className="flex flex-col gap-3" data-testid="substitutes-decided">
          <h3 className="text-[14px] font-semibold">Kort du har beslutat om som ersättare</h3>
          {decided.data!.map((item) => (
            <ApprovalCard
              key={item.approval.id}
              approval={item.approval}
              substituteFor={item.substituteFor}
              context={
                <p className="border-b border-line px-4 py-2 text-[13.5px] text-text-2" data-testid="substitute-context">
                  <span className="font-medium text-text">{item.substituteFor.botName}</span> · som ersättare för {item.substituteFor.ownerName}
                  <span className="text-text-3"> · {formatWhen(item.approval.createdAt)}</span>
                </p>
              }
            />
          ))}
        </section>
      )}
    </div>
  );
}

function ActiveBadge({ substitute }: { substitute: Substitute }) {
  if (substitute.activeNow) {
    return (
      <Badge tone="ok" className="shrink-0">
        <span data-testid="substitute-active">Gäller nu</span>
      </Badge>
    );
  }
  const over = substitute.to !== null && substitute.to < stockholmToday();
  return (
    <Badge className="shrink-0">
      <span data-testid="substitute-inactive">{over ? "Perioden är slut" : "Gäller inte nu"}</span>
    </Badge>
  );
}

function SubstituteRow({ substitute: s, onEdit }: { substitute: Substitute; onEdit: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteSubstitute(s.id);
      removeSubstitute(qc, s.id);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 px-4 py-3" data-testid="substitute-row" data-substitute-name={s.substituteName} data-bot-id={s.botId ?? ""}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] font-medium">{s.substituteName}</span>
          <span className="block text-xs text-text-3" data-testid="substitute-scope">
            {s.botName ? `För ${s.botName}` : "För alla dina bots"} · {substitutePeriod(s)}
          </span>
        </span>
        <ActiveBadge substitute={s} />
        <span className="flex gap-1.5">
          <Button size="sm" disabled={busy} onClick={onEdit} data-testid="substitute-edit">
            Ändra
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove()} data-testid="substitute-remove">
            Ta bort
          </Button>
        </span>
      </div>
      <ErrorText error={error} />
    </li>
  );
}

type Scope = "all" | "bot";
type When = "always" | "period";

function SubstituteForm({ current, onDone }: { current: Substitute | null; onDone: () => void }) {
  const qc = useQueryClient();
  const { me } = useShell();
  const users = useUsers();
  const bots = useBots();
  const own = (bots.data ?? []).filter((b) => !b.archived);
  const people = (users.data ?? []).filter((u) => u.id !== me.id).sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const [personId, setPersonId] = useState(current?.substituteId ?? "");
  const [scope, setScope] = useState<Scope>(current?.botId ? "bot" : "all");
  const [botId, setBotId] = useState(current?.botId ?? "");
  const [when, setWhen] = useState<When>(current?.from || current?.to ? "period" : "always");
  const [from, setFrom] = useState(current?.from ?? "");
  const [to, setTo] = useState(current?.to ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!personId) return setError("Välj vem som ska vara ersättare.");
    if (scope === "bot" && !botId) return setError("Välj vilken bot det gäller.");
    if (when === "period") {
      if (!from && !to) return setError("Ange minst ett datum, eller välj Alltid.");
      if (from && to && from > to) return setError("Slutdatumet kan inte vara före startdatumet.");
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.setSubstitute({
        botId: scope === "bot" ? botId : null,
        substituteId: personId,
        from: when === "period" && from ? from : null,
        to: when === "period" && to ? to : null,
      });
      storeSubstitute(qc, res.substitute);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4 rounded-xl border border-line bg-surface-2/50 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      data-testid="substitute-form"
    >
      <h3 className="text-[14px] font-semibold">{current ? "Ändra ersättare" : "Ny ersättare"}</h3>
      <div className="max-w-xs">
        <Field label="Ersättare" htmlFor="substitute-person">
          <Select id="substitute-person" value={personId} onChange={(e) => setPersonId(e.target.value)} data-testid="substitute-person">
            <option value="">Välj en person</option>
            {people.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13.5px] font-medium">Gäller för</span>
        {current ? (
          <p className="text-[13.5px] text-text-2">{current.botName ? `Boten ${current.botName}` : "Alla dina bots"}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Segmented<Scope>
              label="Gäller för"
              value={scope}
              onChange={setScope}
              options={[
                { value: "all", label: "Alla mina bots" },
                { value: "bot", label: "En bot" },
              ]}
              testId="substitute-scope-choice"
            />
            {scope === "bot" && (
              <Select aria-label="Bot" className="w-auto min-w-40" value={botId} onChange={(e) => setBotId(e.target.value)} data-testid="substitute-bot">
                <option value="">Välj bot</option>
                {own.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
        )}
        {!current && scope === "bot" && <p className="text-xs text-text-3">En bots egen ersättare gäller före den för alla dina bots.</p>}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13.5px] font-medium">När</span>
        <Segmented<When>
          label="När"
          value={when}
          onChange={setWhen}
          options={[
            { value: "always", label: "Alltid" },
            { value: "period", label: "Mellan datum" },
          ]}
          className="self-start"
          testId="substitute-when"
        />
        {when === "period" && (
          <div className="mt-1 flex flex-wrap gap-3">
            <Field label="Från och med" htmlFor="substitute-from">
              <TextInput id="substitute-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-44" data-testid="substitute-from" />
            </Field>
            <Field label="Till och med" htmlFor="substitute-to">
              <TextInput id="substitute-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-44" data-testid="substitute-to" />
            </Field>
          </div>
        )}
        {when === "period" && <p className="text-xs text-text-3">Dagarna räknas hela, svensk tid.</p>}
      </div>
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy} data-testid="substitute-save">
          {busy && <Spinner />}
          Spara
        </Button>
        <Button onClick={onDone} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}
