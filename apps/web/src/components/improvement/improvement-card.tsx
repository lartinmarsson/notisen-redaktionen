"use client";

import type { ImprovementChange, ImprovementProposal } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Check, Clock, FileText, GraduationCap, Pencil, ShieldAlert, Undo2, Wrench, X } from "lucide-react";
import { useId, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatAhead, formatWhen } from "@/lib/format";
import { keepDecided, upsertImprovement } from "@/lib/improvement-queries";
import { useMe } from "@/lib/queries";
import { describeDraft } from "../proactive/schedule-editor";
import { type RoutineDraft, RoutineEditor, useSchedulePreview } from "../proactive/routine-editor";
import { SnoozePanel } from "../proactive/suggestion-card";
import { SkillEditor } from "../skills/skill-editor";
import { Button } from "../ui/button";
import { ErrorText, Field, TextArea, TextInput } from "../ui/field";
import { useToast } from "../ui/toast";
import { TextDiff } from "./text-diff";

/**
 * A förbättringsförslag from a bot's weekly reflection (L-05, L-06, L-08): one design wherever it
 * appears (Väntar på dig, a reflection in the history). The headline and the reason first, then the
 * exact change by kind, the outside-content warning, and Godta (primary), Ändra, Senare, Avfärda;
 * after Godta an Ångra while the hub allows it.
 */

type Kind = ImprovementProposal["kind"];

export function kindLabel(p: Pick<ImprovementProposal, "kind" | "change">): string {
  switch (p.kind) {
    case "routine":
      return "Ny rutin";
    case "skill":
      return p.change.kind === "skill" && p.change.skillId ? "Ändrad färdighet" : "Ny färdighet";
    case "instruction":
      return "Ändrade instruktioner";
    case "missing_tool":
      return "Önskat verktyg";
  }
}

function KindIcon({ kind }: { kind: Kind }) {
  const cls = "size-4 shrink-0 text-accent-text";
  if (kind === "routine") return <CalendarClock className={cls} aria-hidden />;
  if (kind === "skill") return <GraduationCap className={cls} aria-hidden />;
  if (kind === "instruction") return <FileText className={cls} aria-hidden />;
  return <Wrench className={cls} aria-hidden />;
}

function Label({ children }: { children: React.ReactNode }) {
  return <p className="mb-0.5 text-[11.5px] font-semibold tracking-wide text-text-3 uppercase">{children}</p>;
}

// ---- the change, by kind ---------------------------------------------------------------------------

function RoutineChangeView({ botId, change }: { botId: string; change: Extract<ImprovementChange, { kind: "routine" }> }) {
  const draft: RoutineDraft = {
    name: change.name,
    task: change.task,
    schedule: change.schedule,
    delivery: "thread",
    slackChannelId: null,
    tier: null,
    description: describeDraft(change.schedule),
    nextRuns: [],
    sourceText: null,
    group: null,
    skillId: null,
    important: false,
  };
  const preview = useSchedulePreview(botId, change.schedule, draft);
  return (
    <div className="flex flex-col gap-2" data-testid="improvement-routine">
      <div>
        <Label>Rutin</Label>
        <p className="text-[13.5px] font-medium" data-testid="improvement-routine-name">
          {change.name}
        </p>
      </div>
      <div>
        <Label>När</Label>
        <p className="text-[13.5px]" data-testid="improvement-routine-when">
          {preview.description}
        </p>
        {preview.nextRuns.length > 0 && (
          <p className="tabular text-[12.5px] text-text-3" data-testid="improvement-routine-next">
            Nästa: {preview.nextRuns.slice(0, 3).map(formatAhead).join(" · ")}
          </p>
        )}
      </div>
      <div>
        <Label>Uppgift</Label>
        <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="improvement-routine-task">
          {change.task}
        </p>
      </div>
    </div>
  );
}

/** A list with what was added and removed against the version before (a changed skill). */
function ListDiff({ before, after, ordered, testId }: { before: string[] | null; after: string[]; ordered: boolean; testId: string }) {
  const removed = before ? before.filter((x) => !after.includes(x)) : [];
  const List = ordered ? "ol" : "ul";
  return (
    <div data-testid={testId}>
      <List className={`${ordered ? "list-decimal" : "list-disc"} space-y-0.5 pl-5 text-[13.5px] leading-relaxed`}>
        {after.map((x, i) => {
          const added = before !== null && !before.includes(x);
          return (
            <li key={i} className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${added ? "rounded bg-ok/10" : ""}`} data-kind={added ? "added" : "same"}>
              {added && <span className="sr-only">Ny: </span>}
              {x}
            </li>
          );
        })}
      </List>
      {removed.length > 0 && (
        <ul className="mt-1 space-y-0.5 pl-5 text-[13px] text-text-3" aria-label="Tas bort">
          {removed.map((x, i) => (
            <li key={i} className="whitespace-pre-wrap line-through decoration-danger/50 [overflow-wrap:anywhere]" data-kind="removed">
              <span className="sr-only">Tas bort: </span>
              {x}
            </li>
          ))}
        </ul>
      )}
      {after.length === 0 && <p className="text-[13px] text-text-3">Inga.</p>}
    </div>
  );
}

function SkillChangeView({ proposal, change }: { proposal: ImprovementProposal; change: Extract<ImprovementChange, { kind: "skill" }> }) {
  const before = proposal.before?.kind === "skill" ? proposal.before : null;
  return (
    <div className="flex flex-col gap-2" data-testid="improvement-skill">
      <div>
        <Label>Färdighet</Label>
        <p className="text-[13.5px] font-medium" data-testid="improvement-skill-name">
          {change.name}
          {before && before.name !== change.name && <span className="ml-1.5 text-[12.5px] font-normal text-text-3 line-through">{before.name}</span>}
        </p>
        <p className="text-[13px] text-text-2">{change.description}</p>
        {before && before.description !== change.description && (
          <p className="text-[12.5px] text-text-3 line-through decoration-danger/50">{before.description}</p>
        )}
      </div>
      <div>
        <Label>{before ? "Steg (nya markerade)" : "Steg"}</Label>
        <ListDiff before={before?.steps ?? null} after={change.steps} ordered testId="improvement-skill-steps" />
      </div>
      <div>
        <Label>Krav</Label>
        <ListDiff before={before?.requirements ?? null} after={change.requirements} ordered={false} testId="improvement-skill-requirements" />
      </div>
    </div>
  );
}

function InstructionChangeView({ proposal, change }: { proposal: ImprovementProposal; change: Extract<ImprovementChange, { kind: "instruction" }> }) {
  const before = proposal.before?.kind === "instruction" ? (proposal.before.instructions ?? "") : "";
  return (
    <div data-testid="improvement-instruction">
      <Label>Instruktionerna efter ändringen</Label>
      <TextDiff before={before} after={change.after} testId="improvement-diff" />
    </div>
  );
}

function MissingToolView({ change, admin }: { change: Extract<ImprovementChange, { kind: "missing_tool" }>; admin: boolean }) {
  return (
    <div className="flex flex-col gap-2" data-testid="improvement-tool">
      <div>
        <Label>Verktyg</Label>
        <p className="text-[13.5px] font-medium" data-testid="improvement-tool-name">
          {change.tool}
        </p>
      </div>
      <div>
        <Label>Varför</Label>
        <p className="text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{change.why}</p>
      </div>
      <p className="text-[12.5px] text-text-3">
        {admin
          ? "Godtar du sparas önskemålet under Önskade verktyg i Admin. Inget ändras hos boten."
          : "Godtar du går önskemålet till en admin, som kan lägga till verktyget. Inget ändras hos boten."}
      </p>
    </div>
  );
}

function ChangeView({ proposal, admin }: { proposal: ImprovementProposal; admin: boolean }) {
  const c = proposal.change;
  switch (c.kind) {
    case "routine":
      return <RoutineChangeView botId={proposal.botId} change={c} />;
    case "skill":
      return <SkillChangeView proposal={proposal} change={c} />;
    case "instruction":
      return <InstructionChangeView proposal={proposal} change={c} />;
    case "missing_tool":
      return <MissingToolView change={c} admin={admin} />;
  }
}

// ---- "Ändra": the matching editor, prefilled ------------------------------------------------------

function InstructionEditor({
  proposal,
  change,
  onAccept,
  onCancel,
}: {
  proposal: ImprovementProposal;
  change: Extract<ImprovementChange, { kind: "instruction" }>;
  onAccept: (c: ImprovementChange) => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [text, setText] = useState(change.after);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const before = proposal.before?.kind === "instruction" ? (proposal.before.instructions ?? "") : "";
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return setError("Instruktionerna kan inte vara tomma.");
    setBusy(true);
    setError(null);
    try {
      await onAccept({ kind: "instruction", after: text });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="improvement-instruction-editor">
      <Field label="Instruktioner" htmlFor={`${id}-text`}>
        <TextArea id={`${id}-text`} rows={10} maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} data-testid="improvement-instruction-input" />
      </Field>
      <TextDiff before={before} after={text} testId="improvement-edit-diff" />
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy} data-testid="improvement-edit-accept">
          Godta med ändringarna
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}

function MissingToolEditor({
  change,
  onAccept,
  onCancel,
}: {
  change: Extract<ImprovementChange, { kind: "missing_tool" }>;
  onAccept: (c: ImprovementChange) => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [tool, setTool] = useState(change.tool);
  const [why, setWhy] = useState(change.why);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tool.trim() || !why.trim()) return setError("Skriv vilket verktyg och varför.");
    setBusy(true);
    setError(null);
    try {
      await onAccept({ kind: "missing_tool", tool: tool.trim(), why: why.trim() });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3" data-testid="improvement-tool-editor">
      <Field label="Verktyg" htmlFor={`${id}-tool`}>
        <TextInput id={`${id}-tool`} maxLength={200} value={tool} onChange={(e) => setTool(e.target.value)} />
      </Field>
      <Field label="Varför" htmlFor={`${id}-why`}>
        <TextArea id={`${id}-why`} rows={3} maxLength={2000} value={why} onChange={(e) => setWhy(e.target.value)} />
      </Field>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy} data-testid="improvement-edit-accept">
          Godta med ändringarna
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}

function EditView({ proposal, onAccept, onCancel }: { proposal: ImprovementProposal; onAccept: (c: ImprovementChange) => Promise<void>; onCancel: () => void }) {
  const c = proposal.change;
  // The routine and skill editors show their own errors; a thrown error keeps them open.
  switch (c.kind) {
    case "routine":
      return (
        <RoutineEditor
          botId={proposal.botId}
          initial={{
            name: c.name,
            task: c.task,
            schedule: c.schedule,
            delivery: "thread",
            slackChannelId: null,
            tier: null,
            description: describeDraft(c.schedule),
            nextRuns: [],
            sourceText: null,
            group: null,
            skillId: null,
            important: false,
          }}
          proposal={{ onAccept }}
          onDone={onCancel}
          onCancel={onCancel}
        />
      );
    case "skill":
      return (
        <SkillEditor
          botId={proposal.botId}
          skillId={c.skillId}
          initial={{ name: c.name, description: c.description, steps: c.steps, requirements: c.requirements, askTools: [] }}
          initialGroup={null}
          fromRun={false}
          proposal={{ onAccept }}
          onDone={onCancel}
          onCancel={onCancel}
        />
      );
    case "instruction":
      return <InstructionEditor proposal={proposal} change={c} onAccept={onAccept} onCancel={onCancel} />;
    case "missing_tool":
      return <MissingToolEditor change={c} onAccept={onAccept} onCancel={onCancel} />;
  }
}

// ---- the card --------------------------------------------------------------------------------------

/** The hub's refusals in words, with what the person can do. */
function problemText(err: unknown): string {
  // The hub's text says what changed and what to do ("… har ändrats sedan förslaget gjordes … Avfärda det …").
  if (err instanceof ApiError && err.code === "proposal_outdated") return err.message;
  if (err instanceof ApiError && err.code === "undo_conflict") {
    return `${err.message} Ändra själv om du vill ha det som det var.`;
  }
  return errorMessage(err);
}

function StatusLine({ proposal }: { proposal: ImprovementProposal }) {
  switch (proposal.status) {
    case "open":
      return null;
    case "snoozed":
      return (
        <p className="flex items-center gap-1 text-[12.5px] text-text-3" data-testid="improvement-status">
          <Clock className="size-3.5" aria-hidden />
          {proposal.snoozedUntil ? `Tillbaka ${formatAhead(proposal.snoozedUntil)}` : "Senare"}
        </p>
      );
    case "accepted":
      return (
        <p className="flex items-center gap-1 text-[12.5px] text-ok" data-testid="improvement-status">
          <Check className="size-3.5" aria-hidden />
          Godtaget{proposal.edited ? " med dina ändringar" : ""}
          {proposal.decidedAt ? ` ${formatWhen(proposal.decidedAt)}` : ""}.
        </p>
      );
    case "dismissed":
      return (
        <p className="flex items-center gap-1 text-[12.5px] text-text-3" data-testid="improvement-status">
          <X className="size-3.5" aria-hidden />
          Avfärdat{proposal.dismissReason ? `: ${proposal.dismissReason}` : "."}
        </p>
      );
    case "undone":
      return (
        <p className="flex items-center gap-1 text-[12.5px] text-text-3" data-testid="improvement-status">
          <Undo2 className="size-3.5" aria-hidden />
          Godtaget och sedan ångrat.
        </p>
      );
  }
}

type Panel = "edit" | "dismiss" | "snooze" | null;

/** Built on a week that may hold content from outside: the hub's note, shown before accepting (quietly). */
export function OutsideNote({ note }: { note: string | null | undefined }) {
  return (
    <p role="note" className="flex items-start gap-2 text-[12.5px] leading-relaxed text-text-2" data-testid="improvement-outside">
      <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-attention" aria-hidden />
      <span>{note ?? "Förslaget bygger på en vecka där boten läste innehåll utifrån. Läs ändringen noga innan du godtar."}</span>
    </p>
  );
}

/**
 * `outsideNoteAbove`: the note about outside content is said once above this card's reflection's
 * förslag (they all share it), so the card does not repeat it.
 */
export function ImprovementCard({ proposal, context, outsideNoteAbove = false }: { proposal: ImprovementProposal; context?: React.ReactNode; outsideNoteAbove?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const admin = me.data?.user.role === "admin";
  const id = useId();
  const [panel, setPanel] = useState<Panel>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answerable = proposal.status === "open" || proposal.status === "snoozed";

  const act = async (call: () => Promise<{ proposal: ImprovementProposal }>, done?: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await call();
      keepDecided(res.proposal);
      upsertImprovement(qc, res.proposal);
      setPanel(null);
      if (done) toast.info(done);
    } catch (err) {
      setError(problemText(err));
    } finally {
      setBusy(false);
    }
  };

  /** Accepting from the editor: its errors are shown in the editor too, so it stays open. */
  const acceptEdited = async (change: ImprovementChange) => {
    try {
      const res = await api.acceptImprovement(proposal.id, change);
      keepDecided(res.proposal);
      upsertImprovement(qc, res.proposal);
      setPanel(null);
      setError(null);
    } catch (err) {
      throw new ApiError(err instanceof ApiError ? err.status : 0, err instanceof ApiError ? err.code : "unknown", problemText(err));
    }
  };

  return (
    <section
      className={`overflow-hidden rounded-xl border bg-surface ${proposal.status === "open" ? "border-accent/40" : "border-line"}`}
      data-testid="improvement-card"
      data-improvement-id={proposal.id}
      data-kind={proposal.kind}
      data-status={proposal.status}
      aria-label={`Förbättringsförslag: ${proposal.title}`}
    >
      {context}
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-surface-2 px-4 py-2 text-[12.5px] text-text-3">
        <KindIcon kind={proposal.kind} />
        <span className="font-medium text-text-2" data-testid="improvement-kind">
          {kindLabel(proposal)}
        </span>
        {!context && <span>· förslag från {proposal.botName}</span>}
        <span className="ml-auto">{formatWhen(proposal.createdAt)}</span>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3">
        <div>
          <h3 className="text-[15px] leading-snug font-semibold" data-testid="improvement-title">
            {proposal.title}
          </h3>
          <p className="mt-0.5 line-clamp-3 text-[13.5px] leading-relaxed text-text-2 [overflow-wrap:anywhere]" data-testid="improvement-reason">
            {proposal.reason}
          </p>
        </div>

        {proposal.fromOutsideContent && answerable && !outsideNoteAbove && <OutsideNote note={proposal.outsideContentNote} />}

        {panel === "edit" ? (
          <div className="rounded-lg border border-accent/40 p-3" data-testid="improvement-editor">
            <p className="mb-2 text-[12.5px] text-text-2">Ändra förslaget. Det godtas som du sparar det.</p>
            <EditView proposal={proposal} onAccept={acceptEdited} onCancel={() => setPanel(null)} />
          </div>
        ) : (
          <ChangeView proposal={proposal} admin={admin} />
        )}

        <StatusLine proposal={proposal} />
        {proposal.status === "accepted" && !proposal.canUndo && proposal.undoProblem && (
          <p className="text-[12.5px] text-text-3" data-testid="improvement-undo-problem">
            Går inte att ångra: {proposal.undoProblem}
          </p>
        )}
        <ErrorText error={error} />

        {answerable && panel !== "edit" && (
          <>
            <div className="flex flex-wrap items-center gap-2" data-testid="improvement-actions">
              <Button variant="primary" size="sm" disabled={busy} onClick={() => void act(() => api.acceptImprovement(proposal.id))} data-testid="improvement-accept">
                <Check className="size-3.5" aria-hidden />
                Godta
              </Button>
              <Button size="sm" disabled={busy} onClick={() => setPanel("edit")} data-testid="improvement-edit">
                <Pencil className="size-3.5" aria-hidden />
                Ändra
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} aria-expanded={panel === "snooze"} onClick={() => setPanel(panel === "snooze" ? null : "snooze")} data-testid="improvement-snooze-open">
                <Clock className="size-3.5" aria-hidden />
                Senare
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} aria-expanded={panel === "dismiss"} onClick={() => setPanel(panel === "dismiss" ? null : "dismiss")} data-testid="improvement-dismiss-open">
                <X className="size-3.5" aria-hidden />
                Avfärda
              </Button>
            </div>
            {panel === "snooze" && <SnoozePanel busy={busy} testId="improvement-snooze" onSnooze={(u) => void act(() => api.snoozeImprovement(proposal.id, u))} />}
            {panel === "dismiss" && (
              <form
                className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
                data-testid="improvement-dismiss-panel"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(() => api.dismissImprovement(proposal.id, reason.trim() || null));
                }}
              >
                <Field label="Varför? (valfritt)" htmlFor={`${id}-reason`} hint="Boten läser det vid nästa veckoreflektion och föreslår inget liknande på fyra veckor.">
                  <TextInput id={`${id}-reason`} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="improvement-dismiss-reason" />
                </Field>
                <Button type="submit" size="sm" className="self-start" disabled={busy} data-testid="improvement-dismiss">
                  Avfärda förslaget
                </Button>
              </form>
            )}
          </>
        )}
        {proposal.status === "accepted" && proposal.canUndo && (
          <Button size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => void act(() => api.undoImprovement(proposal.id), "Förslaget är ångrat.")} data-testid="improvement-undo">
            <Undo2 className="size-3.5" aria-hidden />
            Ångra
          </Button>
        )}
      </div>
    </section>
  );
}
