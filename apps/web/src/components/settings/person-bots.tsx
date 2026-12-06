"use client";

import type { AdminBot, AdminUser, BotNameConflict, TransferBotsResponse } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft } from "lucide-react";
import { useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { genitive } from "@/lib/format";
import { qk } from "@/lib/queries";
import { refreshAdminBots, useUserBots } from "@/lib/team-queries";
import { BotAvatar } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { AdminBotRow } from "./bots-admin";

/**
 * Personer → a person's bots (U-08), archived included: pause, archive and unarchive each, and move them to
 * another person. Never a link into a bot's chat (U-04).
 */
export function PersonBots({ user, onTransfer }: { user: AdminUser; onTransfer: () => void }) {
  const bots = useUserBots(user.id);
  const list = bots.data ?? [];
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3" data-testid="person-bots">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[13px] font-semibold">
          {genitive(user.name.split(" ")[0] ?? user.name)} bots {bots.data && <span className="font-normal text-text-3">({list.length})</span>}
        </h4>
        {list.length > 0 && (
          <Button size="sm" onClick={onTransfer} data-testid="person-bots-transfer">
            <ArrowRightLeft className="size-3.5" aria-hidden />
            Flytta bots…
          </Button>
        )}
      </div>
      {bots.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : bots.error ? (
        <ErrorText error={errorMessage(bots.error)} />
      ) : list.length === 0 ? (
        <p className="text-[13px] text-text-3" data-testid="person-bots-empty">
          Inga bots.
        </p>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line" data-testid="person-bots-list">
          {list.map((b) => (
            <AdminBotRow key={b.id} bot={b} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** The move dialog for a person, with their bots loaded (Personer, or the offer after deactivating). */
export function TransferBots({ from, onClose }: { from: AdminUser; onClose: () => void }) {
  const bots = useUserBots(from.id);
  if (!bots.data) {
    return bots.error ? (
      <Dialog open onOpenChange={(o) => !o && onClose()} title="Flytta bots">
        <ErrorText error={errorMessage(bots.error)} />
      </Dialog>
    ) : null;
  }
  return <TransferDialog from={from} bots={bots.data} onClose={onClose} />;
}

type Step =
  | { kind: "choose" }
  | { kind: "done"; result: TransferBotsResponse; toName: string };

/**
 * "Flytta bots…": choose bots and the receiver, see plainly what moves and what does not, and settle a name
 * clash (409 bot_name_taken: editable suggested names) or the receiver's bot cap (409 bot_limit_reached:
 * "Tillåt ändå") before resending.
 */
function TransferDialog({ from, bots, onClose }: { from: AdminUser; bots: AdminBot[]; onClose: () => void }) {
  const qc = useQueryClient();
  const people = useQuery({ queryKey: qk.admin.users, queryFn: api.admin.users });
  const receivers = (people.data?.users ?? []).filter((u) => u.active && u.id !== from.id).sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const [picked, setPicked] = useState<Set<string>>(() => new Set(bots.map((b) => b.id)));
  const [toUserId, setToUserId] = useState("");
  const [conflicts, setConflicts] = useState<BotNameConflict[]>([]);
  const [renames, setRenames] = useState<Record<string, string>>({});
  const [overCap, setOverCap] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: "choose" });

  const first = from.name.split(" ")[0] ?? from.name;
  const receiver = receivers.find((u) => u.id === toUserId);
  const toFirst = receiver ? (receiver.name.split(" ")[0] ?? receiver.name) : "mottagaren";
  const allPicked = picked.size === bots.length;

  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
    setConflicts([]);
    setOverCap(null);
  };

  const send = async (overrideCap: boolean) => {
    if (!toUserId) return setError("Välj vem som ska ta över botarna.");
    if (picked.size === 0) return setError("Välj minst en bot.");
    const activeRenames: Record<string, string> = {};
    for (const c of conflicts) {
      if (!picked.has(c.botId)) continue;
      const name = (renames[c.botId] ?? "").trim();
      if (!name) return setError(`Skriv ett nytt namn för ${c.name}.`);
      activeRenames[c.botId] = name;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.admin.transferBots(from.id, {
        ...(allPicked ? { all: true } : { botIds: [...picked] }),
        toUserId,
        ...(Object.keys(activeRenames).length ? { renames: activeRenames } : {}),
        ...(overrideCap ? { overrideCap: true } : {}),
      });
      refreshAdminBots(qc);
      setStep({ kind: "done", result, toName: receiver?.name ?? "" });
    } catch (err) {
      if (err instanceof ApiError && err.code === "bot_name_taken" && err.nameConflicts.length > 0) {
        setConflicts(err.nameConflicts);
        setRenames((old) => {
          const next = { ...old };
          for (const c of err.nameConflicts) if (!next[c.botId]) next[c.botId] = c.suggestedName;
          return next;
        });
        setOverCap(null);
      } else if (err instanceof ApiError && err.code === "bot_limit_reached") {
        setOverCap(err.message);
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Flytta ${genitive(first)} bots`} width="max-w-xl">
      {step.kind === "done" ? (
        <TransferDone result={step.result} toName={step.toName} onClose={onClose} />
      ) : (
        <form
          noValidate
          className="flex flex-col gap-4 text-[13.5px]"
          onSubmit={(e) => {
            e.preventDefault();
            void send(false);
          }}
          data-testid="transfer-dialog"
        >
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 flex w-full items-center justify-between text-[13px] font-medium">
              Bots att flytta
              <button
                type="button"
                className="text-[12.5px] font-normal text-accent-text hover:underline"
                onClick={() => {
                  setPicked(allPicked ? new Set() : new Set(bots.map((b) => b.id)));
                  setConflicts([]);
                  setOverCap(null);
                }}
                data-testid="transfer-pick-all"
              >
                {allPicked ? "Välj ingen" : "Välj alla"}
              </button>
            </legend>
            <ul className="flex flex-col gap-1 rounded-lg border border-line p-1.5">
              {bots.map((b) => (
                <li key={b.id}>
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-surface-2" data-testid="transfer-bot" data-bot-name={b.name}>
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--color-accent)]"
                      checked={picked.has(b.id)}
                      onChange={(e) => toggle(b.id, e.target.checked)}
                    />
                    <BotAvatar avatar={b.avatar} size={22} className={b.archived ? "opacity-50" : ""} />
                    <span className="min-w-0 flex-1 truncate">{b.name}</span>
                    {b.isPrimary && <Badge tone="accent">Huvudbot</Badge>}
                    {b.archived && <Badge>Arkiverad</Badge>}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>

          <div className="max-w-xs">
            <Field label="Till" htmlFor="transfer-to">
              <Select
                id="transfer-to"
                value={toUserId}
                onChange={(e) => {
                  setToUserId(e.target.value);
                  setConflicts([]);
                  setRenames({});
                  setOverCap(null);
                  setError(null);
                }}
                data-testid="transfer-to"
              >
                <option value="">Välj en person</option>
                {receivers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2" data-testid="transfer-explainer">
            <div className="rounded-lg border border-line bg-surface-2/50 px-3 py-2.5">
              <p className="mb-1 text-[12.5px] font-semibold">Följer med boten</p>
              <ul className="flex list-disc flex-col gap-0.5 pl-4 text-[12.5px] text-text-2">
                <li>Tråden och hela historiken</li>
                <li>Botens eget minne om arbetet</li>
                <li>Färdigheter, rutiner, webhooks och bevakningar</li>
                <li>Filer i tråden (kopieras till {genitive(toFirst)} arbetsyta)</li>
                <li>Modell, inställningar och regler</li>
              </ul>
            </div>
            <div className="rounded-lg border border-line bg-surface-2/50 px-3 py-2.5">
              <p className="mb-1 text-[12.5px] font-semibold">Följer inte med</p>
              <ul className="flex list-disc flex-col gap-0.5 pl-4 text-[12.5px] text-text-2">
                <li>{genitive(first)} personliga anteckningar. De är om {first} och stannar hos hen.</li>
                <li>{genitive(first)} sparade inloggningar i valvet</li>
                <li>{genitive(first)} inloggningar i webbläsaren</li>
              </ul>
            </div>
          </div>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-[12.5px] text-text-2">
            <li>Öppna godkännandekort, frågor och överlämningar stängs utan beslut. Pågående uppdrag stoppas.</li>
            <li>Boten lämnar {genitive(first)} grupper.</li>
            <li>
              Från och med nu använder boten {genitive(toFirst)} egna kopplade appar. Appar som {toFirst} inte har kopplat fungerar inte förrän hen gör
              det.
            </li>
          </ul>

          {conflicts.some((c) => picked.has(c.botId)) && (
            <div className="flex flex-col gap-2.5 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2.5" data-testid="transfer-conflicts">
              <p className="text-[13px]">{receiver?.name ?? "Mottagaren"} har redan bots med samma namn. Ge dem nya namn:</p>
              {conflicts
                .filter((c) => picked.has(c.botId))
                .map((c) => (
                  <Field key={c.botId} label={`Nytt namn för ${c.name}`} htmlFor={`transfer-rename-${c.botId}`}>
                    <TextInput
                      id={`transfer-rename-${c.botId}`}
                      value={renames[c.botId] ?? ""}
                      onChange={(e) => setRenames({ ...renames, [c.botId]: e.target.value })}
                      maxLength={40}
                      autoComplete="off"
                      className="bg-surface"
                      data-testid="transfer-rename"
                    />
                  </Field>
                ))}
            </div>
          )}

          {overCap && (
            <div className="flex flex-col gap-2 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2.5" data-testid="transfer-over-cap">
              <p className="text-[13px]">{overCap}</p>
              <Button size="sm" variant="primary" className="self-start" disabled={busy} onClick={() => void send(true)} data-testid="transfer-override">
                Tillåt ändå
              </Button>
            </div>
          )}

          <ErrorText error={error} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onClose} disabled={busy}>
              Avbryt
            </Button>
            <Button type="submit" variant="primary" disabled={busy || picked.size === 0 || !toUserId} data-testid="transfer-confirm">
              {busy && <Spinner />}
              {picked.size === 1 ? "Flytta 1 bot" : `Flytta ${picked.size} bots`}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function TransferDone({ result, toName, onClose }: { result: TransferBotsResponse; toName: string; onClose: () => void }) {
  const copied = result.transferred.reduce((n, t) => n + t.filesCopied, 0);
  const skipped = result.transferred.reduce((n, t) => n + t.filesSkipped, 0);
  return (
    <div className="flex flex-col gap-3 text-[13.5px]" data-testid="transfer-done">
      <p role="status">
        {result.transferred.length === 1 ? "1 bot" : `${result.transferred.length} bots`} flyttades till {toName}.
      </p>
      <ul className="flex flex-col gap-1 text-[13px] text-text-2">
        {result.transferred.map((t) => (
          <li key={t.botId} data-testid="transfer-done-bot">
            {t.previousName ? `${t.previousName} heter nu ${t.name}` : t.name}
          </li>
        ))}
      </ul>
      {(copied > 0 || skipped > 0) && (
        <p className="text-[13px] text-text-2">
          {copied === 1 ? "1 fil" : `${copied} filer`} från trådarna kopierades till {genitive(toName)} arbetsyta, i mappen flyttat.
          {skipped > 0 && ` ${skipped === 1 ? "1 fil" : `${skipped} filer`} gick inte att kopiera (borttagen eller arbetsytan full).`}
        </p>
      )}
      <Button variant="primary" className="self-end" onClick={onClose} data-testid="transfer-close">
        Klart
      </Button>
    </div>
  );
}

/** After deactivating someone with bots: offer to move or archive them (U-08). */
export function AfterDeactivate({ user, onMove, onClose }: { user: AdminUser; onMove: () => void; onClose: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = user.name.split(" ")[0] ?? user.name;
  const archiveAll = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.admin.userBotsAction(user.id, "archive", { all: true });
      refreshAdminBots(qc);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 text-[13.5px]" data-testid="after-deactivate">
      <p role="status" className="font-medium">
        {user.name} är avstängd.
      </p>
      <p className="text-text-2">
        Vill du flytta eller arkivera hens bots? Hens bots tar inget nytt arbete medan {first} är avstängd. Flyttar du dem till någon annan
        fortsätter de arbeta där. Du kan också göra det senare under {first} i Personer.
      </p>
      <ErrorText error={error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onClose} disabled={busy} data-testid="after-deactivate-later">
          Inte nu
        </Button>
        <Button onClick={() => void archiveAll()} disabled={busy} data-testid="after-deactivate-archive">
          {busy && <Spinner />}
          Arkivera alla
        </Button>
        <Button variant="primary" onClick={onMove} disabled={busy} data-testid="after-deactivate-move">
          <ArrowRightLeft className="size-3.5" aria-hidden />
          Flytta bots…
        </Button>
      </div>
    </div>
  );
}
