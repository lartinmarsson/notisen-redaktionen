"use client";

import type { AskAccessResponse, AskEntry, AskEntryRule, AskEntrySubject, AskPolicy, Bot } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { ASK_POLICY_HINTS, ASK_POLICY_LABELS, ASK_RULE_LABELS } from "@/lib/labels";
import { setAskAccess, useAskAccess, useColleagueBots, useMeId, useUsers } from "@/lib/queries";
import { Button, IconButton } from "../ui/button";
import { ErrorText, Select } from "../ui/field";
import { Spinner } from "../ui/spinner";

const POLICIES: AskPolicy[] = ["ask", "listed", "none"];
const RULES: AskEntryRule[] = ["allow", "ask_each"];

function entryName(e: AskEntry): string {
  return e.subject.type === "bot" ? `${e.subjectName} (${e.ownerName}s bot)` : `${e.subjectName} – alla bots`;
}

/** Encodes a subject in a <select> value: "user:<id>" or "bot:<id>". */
function parseSubject(value: string): AskEntrySubject | null {
  const [type, id] = value.split(":");
  if (!id) return null;
  if (type === "user") return { type: "user", userId: id };
  if (type === "bot") return { type: "bot", botId: id };
  return null;
}

/** Runs one ask-access change; the hub answers with the whole access, which replaces the cache. */
function useAccessChange(botId: string) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (change: () => Promise<AskAccessResponse>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      setAskAccess(qc, botId, await change());
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function AddEntry({ bot, entries }: { bot: Bot; entries: AskEntry[] }) {
  const meId = useMeId();
  const users = useUsers();
  const colleagueBots = useColleagueBots();
  const [subject, setSubject] = useState("");
  const [rule, setRule] = useState<AskEntryRule>("allow");
  const { busy, error, run } = useAccessChange(bot.id);
  const subjectId = useId();
  const ruleId = useId();

  const listed = new Set(entries.map((e) => (e.subject.type === "bot" ? `bot:${e.subject.botId}` : `user:${e.subject.userId}`)));
  const people = (users.data ?? []).filter((u) => u.id !== meId && !listed.has(`user:${u.id}`));
  const otherBots = (colleagueBots.data ?? []).filter((b) => !listed.has(`bot:${b.id}`));

  const add = async () => {
    const parsed = parseSubject(subject);
    if (!parsed) return;
    if (await run(() => api.addAskEntry(bot.id, { subject: parsed, rule }))) setSubject("");
  };

  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
      data-testid="ask-entry-form"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={subjectId} className="text-[12.5px] text-text-3">
          Lägg till en kollega eller en bot
        </label>
        <Select id={subjectId} value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="ask-entry-subject">
          <option value="">Välj …</option>
          {people.length > 0 && (
            <optgroup label="Kollegor (alla deras bots)">
              {people.map((u) => (
                <option key={u.id} value={`user:${u.id}`}>
                  {u.name} – alla bots
                </option>
              ))}
            </optgroup>
          )}
          {otherBots.length > 0 && (
            <optgroup label="En viss bot">
              {otherBots.map((b) => (
                <option key={b.id} value={`bot:${b.id}`}>
                  {b.name} ({b.ownerName}s bot)
                </option>
              ))}
            </optgroup>
          )}
        </Select>
      </div>
      <div className="flex items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={ruleId} className="text-[12.5px] text-text-3">
            Regel
          </label>
          <Select id={ruleId} value={rule} onChange={(e) => setRule(e.target.value as AskEntryRule)} data-testid="ask-entry-rule">
            {RULES.map((r) => (
              <option key={r} value={r}>
                {ASK_RULE_LABELS[r]}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" variant="primary" disabled={!subject || busy} data-testid="ask-entry-add">
          <Plus className="size-3.5" aria-hidden />
          Lägg till
        </Button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

function EntryRow({ bot, entry }: { bot: Bot; entry: AskEntry }) {
  const { busy, error, run } = useAccessChange(bot.id);
  const name = entryName(entry);
  return (
    <li className="flex flex-col gap-1 py-2" data-testid="ask-entry" data-subject-name={entry.subjectName}>
      <span className="text-[13px] font-medium [overflow-wrap:anywhere]">{name}</span>
      <div className="flex items-center gap-2">
        <Select
          aria-label={`Regel för ${name}`}
          value={entry.rule}
          disabled={busy}
          className="min-w-0 flex-1"
          onChange={(e) => void run(() => api.updateAskEntry(bot.id, entry.id, e.target.value as AskEntryRule))}
          data-testid="ask-entry-rule-select"
        >
          {RULES.map((r) => (
            <option key={r} value={r}>
              {ASK_RULE_LABELS[r]}
            </option>
          ))}
        </Select>
        <IconButton
          label={`Ta bort ${name}`}
          disabled={busy}
          onClick={() => void run(() => api.deleteAskEntry(bot.id, entry.id))}
          data-testid="ask-entry-remove"
        >
          <Trash2 className="size-4" aria-hidden />
        </IconButton>
      </div>
      <ErrorText error={error} />
    </li>
  );
}

/** "Frågor från kollegors bots": who may ask this bot (S-03). */
export function CollaborationTab({ bot }: { bot: Bot }) {
  const access = useAskAccess(bot.id);
  const policyChange = useAccessChange(bot.id);
  // Shown as chosen at once; the hub's answer then replaces the cached access.
  const [choosing, setChoosing] = useState<AskPolicy | null>(null);
  const name = `ask-policy-${bot.id}`;
  const choose = async (p: AskPolicy) => {
    setChoosing(p);
    await policyChange.run(() => api.setAskPolicy(bot.id, p));
    setChoosing(null);
  };

  return (
    <div className="flex flex-col gap-5" data-testid="collaboration-tab">
      <section className="flex flex-col gap-3">
        <div>
          <h3 className="text-[13px] font-semibold">Frågor från kollegors bots</h3>
          <p className="mt-1 text-[12.5px] text-text-2" data-testid="ask-explainer">
            När en annan bot frågar {bot.name} svarar den med dina verktyg och behörigheter, och allt som skriver eller
            skickar något frågar dig först. Dina egna bots kan alltid fråga.
          </p>
        </div>
        {access.isPending ? (
          <Spinner className="size-4 text-text-3" label="Laddar" />
        ) : access.error ? (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(access.error)}
          </p>
        ) : (
          <>
            <fieldset className="flex flex-col gap-1" data-testid="ask-policy">
              <legend className="sr-only">Vem får fråga {bot.name}</legend>
              {POLICIES.map((p) => (
                <label
                  key={p}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 ${
                    (choosing ?? access.data.policy) === p ? "border-accent/60 bg-accent-soft/40" : "border-line hover:bg-surface-2"
                  }`}
                >
                  <input
                    type="radio"
                    name={name}
                    value={p}
                    checked={(choosing ?? access.data.policy) === p}
                    disabled={policyChange.busy}
                    onChange={() => void choose(p)}
                    className="mt-1 accent-[var(--accent)]"
                  />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium">{ASK_POLICY_LABELS[p]}</span>
                    <span className="block text-[12px] text-text-3">{ASK_POLICY_HINTS[p]}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <ErrorText error={policyChange.error} />

            <div className="flex flex-col gap-2">
              <h4 className="text-[12.5px] font-semibold text-text-2">Listan</h4>
              {access.data.entries.length === 0 ? (
                <p className="text-[12.5px] text-text-3" data-testid="ask-entries-empty">
                  Ingen i listan än. ”Tillåt alltid” på en fråga lägger till boten här.
                </p>
              ) : (
                <ul className="divide-y divide-line" data-testid="ask-entries">
                  {access.data.entries.map((e) => (
                    <EntryRow key={e.id} bot={bot} entry={e} />
                  ))}
                </ul>
              )}
              <AddEntry bot={bot} entries={access.data.entries} />
            </div>
          </>
        )}
      </section>
    </div>
  );
}
