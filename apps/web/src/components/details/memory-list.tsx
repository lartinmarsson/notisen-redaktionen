"use client";

import type { Bot, MemoryNote, MemoryScope, MemoryState } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, CalendarClock, ChevronRight, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { useUpdateGuard } from "@/lib/update-guard";
import { useShell } from "../shell/shell-context";
import { Button, IconButton } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";

export const scopeLabels: Record<MemoryScope, string> = {
  bot: "Botens egna",
  section: "Sektionen",
  company: "Företaget",
  user: "Om dig",
};

const sources = {
  auto: "Sparad automatiskt",
  manual: "Sparad av dig",
  import: "Importerad",
  request: "Sparad på din begäran",
};

type Audience = { bot: Bot; bots: Bot[]; section: string | undefined };

function appliesTo(scope: MemoryScope, audience?: Audience) {
  if (scope === "bot") return "Bara " + audience?.bot.name;
  if (scope === "section") return "Dina bots i " + (audience?.section ?? "den här sektionen");
  return "Alla dina bots";
}

// datetime-local uses the device's timezone. Preserve the exact stored deadline on unrelated edits.
function localDate(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function MemoryEditor({ note: latest, audience, moveTo, onSaved, onCancel }: {
  note?: MemoryNote;
  audience?: Audience;
  moveTo?: Bot;
  onSaved: () => void;
  onCancel: () => void;
}) {
  useUpdateGuard("edit");
  const qc = useQueryClient();
  const id = useId();
  // Keep the version the user began editing even if realtime updates the query meanwhile.
  const [note] = useState(latest);
  const [text, setText] = useState(note?.text ?? "");
  const [scope, setScope] = useState<MemoryScope>(note?.scope ?? "bot");
  const [core, setCore] = useState(note?.protected ?? false);
  const [expiry, setExpiry] = useState(localDate(note?.expiresAt));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError(null);
    const expiresAt = expiry === localDate(note?.expiresAt) ? note?.expiresAt ?? null : expiry ? new Date(expiry).toISOString() : null;
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
      setError("Välj en tid i framtiden eller ta bort slutdatumet.");
      return;
    }
    const fields = {
      text: text.trim(), protected: core, expiresAt,
      ...(scope === "section" && audience ? { expectedSectionId: audience.bot.sectionId ?? null } : {}),
    };
    setBusy(true);
    try {
      if (note) {
        const target = moveTo ? { scope: "bot" as const, botId: moveTo.id }
          : audience && scope !== note.scope ? { scope, botId: audience.bot.id } : {};
        await api.updateMemory(note.id, { ...fields, ...target, expectedUpdatedAt: note.updatedAt });
      } else if (audience) {
        await api.createMemory({ ...fields, scope, botId: audience.bot.id });
      }
      await qc.invalidateQueries({ queryKey: ["memory"] });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex min-w-0 flex-col gap-3 rounded-xl border border-line-strong bg-surface p-3" data-testid="memory-editor"
      onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {moveTo && (
        <p id={id + "-move"} className="text-sm leading-5 text-text-2 [overflow-wrap:anywhere]">
          När du sparar flyttas minnet från Om dig till Botens egna. Därefter gäller det bara <strong className="text-text">{moveTo.name}</strong>.
        </p>
      )}
      <TextArea rows={3} autoFocus required maxLength={2000} aria-label="Anteckningens text"
        aria-describedby={moveTo ? id + "-move" : undefined}
        placeholder="Vad ska boten komma ihåg?" value={text} onChange={(e) => setText(e.target.value)} />
      {audience && (
        <Field label="Gäller för" htmlFor={id + "-scope"} hint={appliesTo(scope, audience) + "."}>
          <Select id={id + "-scope"} value={scope} onChange={(e) => setScope(e.target.value as MemoryScope)}>
            <option value="bot">Bara {audience.bot.name}</option>
            <option value="section" disabled={!audience.bot.sectionId}>
              {audience.bot.sectionId ? "Sektion · " + (audience.section ?? "Botens sektion") : "Sektion · Boten saknar sektion"}
            </option>
            <option value="company">Företaget · Alla mina bots</option>
            <option value="user">Om mig · Alla mina bots</option>
          </Select>
        </Field>
      )}
      <div>
        <div className="flex items-center justify-between gap-2 text-[13.5px] font-medium">
          <label htmlFor={id + "-core"}>Skyddad kärnregel</label>
          <Switch id={id + "-core"} label="Skyddad kärnregel" checked={core} onCheckedChange={setCore} />
        </div>
        <p className="mt-1 text-xs text-text-3">Boten får inte skriva över eller glömma regeln.</p>
      </div>
      <Field label="Gäller till (valfritt)" htmlFor={id + "-expiry"} hint="Lokal tid på den här enheten. Lämna tomt för att behålla minnet.">
        <TextInput className="min-w-0" type="datetime-local" id={id + "-expiry"} value={expiry} onChange={(e) => setExpiry(e.target.value)} />
      </Field>
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button size="sm" type="submit" variant="primary" disabled={busy || !text.trim()}>Spara</Button>
        <Button size="sm" disabled={busy} onClick={onCancel}>Avbryt</Button>
      </div>
    </form>
  );
}

function NoteItem({ note, audience, state, sourceBot }: {
  note: MemoryNote; audience: Audience | undefined; state: MemoryState; sourceBot: Bot | undefined;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<"edit" | "move" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const members = audience?.bots.filter((b) => note.scope !== "section" || b.sectionId === note.sectionId);
  const expired = !!note.expiresAt && Date.parse(note.expiresAt) <= Date.now();
  const history = state === "history";
  const destination = state === "active" && !expired && note.scope === "user" && (note.createdBy === "auto" || note.createdBy === "request")
    && !note.orphaned && !sourceBot?.archived ? sourceBot : undefined;

  const change = async (action: "archive" | "restore" | "trash") => {
    setBusy(true);
    try {
      await api.updateMemory(note.id, { action, expectedUpdatedAt: note.updatedAt });
      await qc.invalidateQueries({ queryKey: ["memory"] });
      setConfirming(false);
      toast.info(action === "archive" ? "Minnet är arkiverat." : action === "trash" ? "Flyttat till papperskorgen." :
        history ? "Kopian finns bland aktiva minnen." : "Minnet är återställt.");
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  const moveTo = editing === "move" ? destination : undefined;
  if (editing === "edit" || moveTo) return (
    <MemoryEditor note={note} {...(moveTo ? { moveTo } : audience && { audience })}
      onSaved={() => {
        setEditing(null);
        if (moveTo) toast.info("Minnet gäller nu bara " + moveTo.name + ".");
      }} onCancel={() => setEditing(null)} />
  );
  return (
    <div className="flex min-w-0 flex-col gap-2 text-xs text-text-3 [overflow-wrap:anywhere]" data-testid="memory-note">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-text-2">{scopeLabels[note.scope]}</span>
        {note.protected && (
          <span className="inline-flex items-center gap-1 text-accent" data-testid="memory-core">
            <ShieldCheck className="size-3.5" aria-hidden /> Kärnregel
          </span>
        )}
        <time dateTime={note.updatedAt} title={formatFull(note.updatedAt)} className="ml-auto">{formatWhen(note.updatedAt)}</time>
      </div>
      <p className="text-sm leading-snug whitespace-pre-wrap text-text" data-testid="memory-text">{note.text}</p>
      <p>{appliesTo(note.scope, audience)}</p>
      {note.expiresAt && (
        <p className="flex items-center gap-1.5" data-testid="memory-expiration">
          <CalendarClock className="size-3.5 shrink-0" aria-hidden /> {expired ? "Utgick" : "Gäller till"} {formatFull(note.expiresAt)}
        </p>
      )}
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-1 hover:text-text" data-testid="memory-created-by" data-created-by={note.createdBy}>
          <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" aria-hidden />
          {sources[note.createdBy]}{sourceBot ? " · " + sourceBot.name : ""}
        </summary>
        <div className="mt-2 space-y-1.5 border-l border-line-strong pl-2.5 leading-relaxed">
          <p>Skapad {formatFull(note.createdAt)} · Ändrad {formatFull(note.updatedAt)}</p>
          {note.evidence && (
            <div className="space-y-1" data-testid="memory-evidence">
              <p className="text-text">Med i {note.evidence.supplied} svar · {note.evidence.up} {note.evidence.up === 1 ? "positivt" : "positiva"} · {note.evidence.down} {note.evidence.down === 1 ? "negativt" : "negativa"} · {note.evidence.corrected} med rättelse eller anmärkning</p>
              {note.evidence.linked > 0 && <p>Hittades via ett delat minne från en annan bot i {note.evidence.linked} svar.</p>}
              {note.evidence.prioritized && <p>Kan få förtur bland liknande automatiska minnen.</p>}
              <p>Gäller botens senaste 100 privata svar inom 30 dagar. Omdömen gäller hela svaret. Att ett minne fanns med visar inte hur det påverkade svaret.</p>
            </div>
          )}
          {note.archivedAt && <p>Arkiverad {formatFull(note.archivedAt)}</p>}
          {note.trashedAt && <p>Borttagen {formatFull(note.trashedAt)}</p>}
          <p data-testid="memory-source">
            {note.sourceExcerpt ? (
              <>Ditt meddelande {note.sourceAt && formatFull(note.sourceAt)} <q className="text-text-2">{note.sourceExcerpt}</q></>
            ) : note.createdBy === "import" ? "Från din import." : note.createdBy === "manual" ? "Du lade till minnet själv." : "Källmeddelandet finns inte längre."}
          </p>
          {note.reason && <p>{note.reason}</p>}
          {members && note.scope !== "bot" && <p>{appliesTo(note.scope, audience)} · {members.map((b) => b.name).join(", ")}</p>}
        </div>
      </details>
      {expired && state !== "active" && <p>Vid återställning tas slutdatumet bort.</p>}
      <div className="flex flex-wrap items-center gap-1">
        {confirming ? (
          <>
            <span className="mr-1">Flytta till papperskorgen?</span>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void change("trash")}>Radera</Button>
            <Button size="sm" disabled={busy} onClick={() => setConfirming(false)}>Behåll</Button>
          </>
        ) : (
          <>
            {state === "active" ? (
              <>
                <Button size="sm" variant="ghost" className="-ml-2" disabled={busy}
                  onClick={() => setEditing("edit")} aria-label={`Ändra: ${note.text}`}>Ändra</Button>
                {destination && (
                  <Button size="sm" variant="ghost" className="h-auto min-h-7 max-w-full text-left whitespace-normal text-accent-text"
                    disabled={busy} onClick={() => setEditing("move")}>Flytta till {destination.name}</Button>
                )}
                {audience && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void change("archive")}>
                  <Archive className="size-3.5" aria-hidden /> Arkivera
                </Button>}
              </>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => void change("restore")}>
                <RotateCcw className="size-3.5" aria-hidden /> {history ? "Återställ som kopia" : "Återställ"}
              </Button>
            )}
            {(state === "active" || state === "archived") && (
              <IconButton size="sm" className="ml-auto" disabled={busy} label={`Radera: ${note.text}`} onClick={() => setConfirming(true)}>
                <Trash2 className="size-3.5" aria-hidden />
              </IconButton>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function MemoryList({ notes, empty, testId, audience, sourceBots, state = "active" }: {
  notes: MemoryNote[]; empty: string; testId: string; audience?: Audience; sourceBots?: Bot[]; state?: MemoryState;
}) {
  const { me } = useShell();
  if (!notes.length) return <p className="rounded-lg border border-dashed border-line p-3 text-[13.5px] text-text-3" data-testid={testId}>{empty}</p>;
  const owned = new Map((audience?.bots ?? sourceBots ?? []).filter((b) => b.ownerId === me.id).map((b) => [b.id, b]));
  return (
    <ul className="flex min-w-0 flex-col gap-2" data-testid={testId}>
      {notes.map((n) => (
        <li key={n.id} data-testid={`memory-${n.scope}`} className="rounded-xl border border-line bg-surface p-3">
          <NoteItem note={n} audience={audience} state={state} sourceBot={n.createdByBotId ? owned.get(n.createdByBotId) : undefined} />
        </li>
      ))}
    </ul>
  );
}
