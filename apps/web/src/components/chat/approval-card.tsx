"use client";

import type { Approval, ApprovalDecision, JsonObject, SubstituteFor, ToolCall } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, CheckCheck, GlobeLock, GraduationCap, MessagesSquare, Pencil, RotateCcw, ShieldAlert, X } from "lucide-react";
import { memo, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatWhen, genitive } from "@/lib/format";
import { APPROVAL_STATUS_LABELS, argLabel, CATEGORY_LABELS, displayToolName } from "@/lib/labels";
import { findBotTool, qk, refresh, upsertApproval, upsertGroup, useBots, useRunDetail, useTools } from "@/lib/queries";
import { upsertMessageIn } from "@/lib/realtime-cache";
import { useUpdateGuard } from "@/lib/update-guard";
import { useToolLabel } from "../skills/skill-parts";
import { BrowserApprovalView, browserActionHeadline } from "../browser/browser-approval";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Select, TextArea, TextInput } from "../ui/field";
import { ArgumentsView, displayValue, isLongValue, orderedEntries } from "./arguments-view";
import { ChoiceCard } from "./choice-card";

type ParamSchema = { type?: string | string[] };

function paramType(parameters: JsonObject | undefined, key: string): string | undefined {
  const props = parameters?.properties;
  if (typeof props !== "object" || props === null) return undefined;
  const p = (props as Record<string, ParamSchema>)[key];
  const t = p?.type;
  return Array.isArray(t) ? t.find((x) => x !== "null") : t;
}

/** How a field is edited: by the tool's schema, else by the value the bot proposed. */
function fieldKind(parameters: JsonObject | undefined, key: string, original: unknown): "string" | "number" | "boolean" | "json" {
  const t = paramType(parameters, key);
  if (t === "string") return "string";
  if (t === "number" || t === "integer") return "number";
  if (t === "boolean") return "boolean";
  if (t === "object" || t === "array") return "json";
  if (typeof original === "string") return "string";
  if (typeof original === "number") return "number";
  if (typeof original === "boolean") return "boolean";
  return "json";
}

type Parsed = { args: JsonObject; errors: Record<string, string> };

/** Turns the edit form's strings back into typed arguments, with a Swedish error per field. */
function parseEdited(drafts: Record<string, string>, original: JsonObject, parameters: JsonObject | undefined): Parsed {
  const args: JsonObject = {};
  const errors: Record<string, string> = {};
  for (const [key, raw] of Object.entries(drafts)) {
    const kind = fieldKind(parameters, key, original[key]);
    if (kind === "string") args[key] = raw;
    else if (kind === "number") {
      const n = Number(raw.replace(",", ".").trim());
      if (raw.trim() === "" || !Number.isFinite(n)) errors[key] = "Måste vara ett tal.";
      else args[key] = n;
    } else if (kind === "boolean") args[key] = raw === "true";
    else {
      try {
        args[key] = JSON.parse(raw) as unknown;
      } catch {
        errors[key] = "Inte giltig JSON. Kontrollera klamrar, citattecken och kommatecken.";
      }
    }
  }
  return { args, errors };
}

/**
 * The hub's validation message names the failing field: "to: …" for built-in tools and
 * "data/recipient/name must …" (JSON schema) for connector tools. Returns the top-level key.
 */
/**
 * The hub's validation errors (`error.fields`, JSON pointers like "/message/subject") per top-level
 * argument. A nested path is named in the text ("subject: …"); "" (the whole object) has no field.
 */
function fieldErrorsOf(fields: { path: string; message: string }[], keys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    const parts = f.path.split("/").slice(1).map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    const key = parts[0];
    if (key === undefined || !keys.includes(key)) continue;
    const rest = parts.slice(1).join(".");
    const text = rest ? `${rest}: ${f.message}` : f.message;
    out[key] = out[key] ? `${out[key]} ${text}` : text;
  }
  return out;
}

// Older decisions sometimes recorded the requested duration even though the hub stored no rule.
function displayedStatus(approval: Approval) {
  if (approval.status === "allowed_always" &&
      (approval.reason !== "rule" || approval.resolutionNote?.startsWith("Gällde bara den här gången"))) {
    return "allowed_once";
  }
  return approval.status;
}

function StatusBadge({ approval }: { approval: Approval }) {
  const tone =
    approval.status === "pending"
      ? "attention"
      : approval.status === "allowed_once" || approval.status === "allowed_always"
        ? "ok"
        : approval.status === "denied"
          ? "danger"
          : "neutral";
  return (
    <Badge tone={tone} className="h-6 px-2 text-[12.5px]">
      {approval.status === "allowed_once" || approval.status === "allowed_always" ? (
        <Check className="size-3" aria-hidden />
      ) : approval.status === "denied" ? (
        <X className="size-3" aria-hidden />
      ) : null}
      {APPROVAL_STATUS_LABELS[displayedStatus(approval)]}
    </Badge>
  );
}

/** propose_routine: the hub's summary is "Ny rutin: …\nNär: …\nUppgift: …\nLeverans: …\nNästa körningar: …". */
function RoutineProposalView({ lines }: { lines: string[] }) {
  const rows = lines
    .map((l) => {
      const i = l.indexOf(": ");
      return i === -1 ? null : { label: l.slice(0, i), value: l.slice(i + 2) };
    })
    .filter((r): r is { label: string; value: string } => r !== null);
  if (rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[13.5px]" data-testid="routine-proposal-card">
      {rows.map((r) => (
        <div key={r.label} className="contents" data-testid="routine-proposal-row">
          <dt className="text-text-3">{r.label}</dt>
          <dd className="min-w-0 break-words">
            {r.label === "Nästa körningar" ? (
              <ul className="flex flex-col">
                {r.value.split("; ").map((v) => (
                  <li key={v} className="tabular">
                    {v}
                  </li>
                ))}
              </ul>
            ) : (
              r.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** propose_skill: exactly what would be saved – name, when it fits, steps, requirements, tools that always ask. */
function SkillProposalView({ botId, args, unknownTools }: { botId: string; args: JsonObject; unknownTools: Set<string> }) {
  const toolLabel = useToolLabel(botId);
  const steps = strList(args.steps);
  const requirements = strList(args.requirements);
  const askTools = strList(args.askTools);
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[13.5px]" data-testid="skill-proposal-card">
      <div>
        <p className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">Färdighet</p>
        <p className="font-semibold" data-testid="skill-proposal-name">
          {typeof args.name === "string" ? args.name : ""}
        </p>
        {typeof args.description === "string" && <p className="text-text-2">{args.description}</p>}
      </div>
      <div>
        <p className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">Steg</p>
        <ol className="list-decimal space-y-0.5 pl-5" data-testid="skill-proposal-steps">
          {steps.map((x, i) => (
            <li key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {x}
            </li>
          ))}
        </ol>
      </div>
      <div>
        <p className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">Krav</p>
        {requirements.length === 0 ? (
          <p className="text-text-3">Inga krav.</p>
        ) : (
          <ul className="list-disc space-y-0.5 pl-5" data-testid="skill-proposal-requirements">
            {requirements.map((x, i) => (
              <li key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {x}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">Fråga alltid före</p>
        {askTools.length === 0 ? (
          <p className="text-text-3">Inga verktyg.</p>
        ) : (
          <ul className="flex flex-col gap-0.5" data-testid="skill-proposal-ask">
            {askTools.map((t) => (
              <li key={t} className="flex flex-wrap items-center gap-2" data-tool={t} data-unknown={unknownTools.has(t) ? "true" : undefined}>
                {unknownTools.has(t) ? <code className="rounded bg-surface px-1">{t}</code> : <span title={t}>{toolLabel(t).label}</span>}
                {unknownTools.has(t) && <span className="text-[13px] text-attention">Boten har inget sådant verktyg: det sparas men har ingen verkan.</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function outcomeText(toolCall: ToolCall | undefined): { text: string; tone: "ok" | "error" } | null {
  if (!toolCall) return null;
  if (toolCall.outcome === "ok") return { text: "Utfört.", tone: "ok" };
  if (toolCall.outcome === "error") return { text: `Misslyckades: ${toolCall.error ?? "okänt fel"}`, tone: "error" };
  if (toolCall.outcome === "aborted") return { text: "Avbröts innan det utfördes.", tone: "error" };
  return null;
}

/**
 * A card closed without a decision because the person wrote a new message in the thread: quieter
 * than a declined card (nothing was refused), with the hub's note and one way to take it up again,
 * a normal message in the same thread or group.
 */
function ClosedByMessageCard({
  approval,
  name,
  headline,
  titleId,
  context,
}: {
  approval: Approval;
  name: string;
  headline: string;
  titleId: string;
  context?: React.ReactNode;
}) {
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const takeUp = async () => {
    setState("sending");
    setError(null);
    const text = `Ta upp igen: ${headline.trim()}`.slice(0, 20000);
    try {
      if (approval.groupId) {
        const res = await api.sendGroupMessage(approval.groupId, { text });
        upsertGroup(qc, res.group);
        upsertMessageIn(qc, qk.groupMessages(approval.groupId), res.message);
      } else {
        const res = await api.sendMessage(approval.botId, { text });
        upsertMessageIn(qc, qk.messages(approval.botId), res.message);
        void refresh(qc, { queryKey: qk.runs(approval.botId) });
      }
      setState("sent");
    } catch (err) {
      setError(errorMessage(err));
      setState("idle");
    }
  };
  return (
    <section
      aria-labelledby={titleId}
      data-testid="approval-card"
      data-status={displayedStatus(approval)}
      data-closed-by-message="true"
      data-approval-id={approval.id}
      className="overflow-hidden rounded-xl border border-dashed border-line bg-surface/60"
    >
      {context}
      <div className="flex flex-col gap-1.5 px-4 py-2.5 text-[13.5px]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ShieldAlert className="size-3.5 shrink-0 text-text-3" aria-hidden />
          <h3 id={titleId} className="min-w-0 flex-1 text-[13px] font-medium text-text-2">
            Stängd utan beslut · {name}
          </h3>
          {state === "sent" ? (
            <span className="text-[12.5px] text-text-3" data-testid="approval-take-up-sent">
              Skickat
            </span>
          ) : (
            <Button size="sm" variant="ghost" disabled={state === "sending"} onClick={() => void takeUp()} data-testid="approval-take-up">
              <RotateCcw className="size-3.5" aria-hidden />
              Ta upp igen
            </Button>
          )}
        </div>
        <p className="text-text-2 [overflow-wrap:anywhere]" data-testid="approval-headline">
          {headline}
        </p>
        {approval.resolutionNote && (
          <p className="text-[12.5px] text-text-3" data-testid="approval-resolution-note">
            {approval.resolutionNote}
          </p>
        )}
        <ErrorText error={error} />
      </div>
    </section>
  );
}

/**
 * The most important component in the product: exactly what will happen, and four equally
 * sized choices. Resolved cards stay in the transcript showing the decision.
 */
function ApprovalCardView({
  approval,
  toolCall,
  context,
  substituteFor = null,
}: {
  approval: Approval;
  toolCall?: ToolCall | undefined;
  /** Shown above the card in lists outside the chat (bot name, link). */
  context?: React.ReactNode;
  /**
   * M8 step A (G-04): you see a colleague's card as their substitute. You may allow once (also with changes) or
   * deny, never "Tillåt alltid" (rules stay the owner's), and the bot itself is not yours to open.
   */
  substituteFor?: SubstituteFor | null;
}) {
  const qc = useQueryClient();
  const asSubstitute = substituteFor !== null;
  const tools = useTools(approval.botId, !asSubstitute);
  const parameters = findBotTool(tools.data, approval.tool)?.parameters;
  const name = displayToolName(approval.tool, approval.connectorName, approval.title);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = approval.status === "pending";
  useUpdateGuard(pending && editing ? "edit" : null);
  const executedArgs = approval.editedArguments ?? approval.arguments;
  // Answering a colleague's bot (S-12): the hub puts the explanation first, then the action.
  const askedByOther = approval.reason === "asked_by_other";
  // A proposal (propose_routine): "Tillåt alltid" would only act as once, so it is not offered.
  const confirmOnly = approval.reason === "confirm";
  const isRoutineProposal = approval.tool === "propose_routine";
  const isModelProposal = approval.tool === "configure_models" && approval.connectorId === null;
  const isMemoryProposal = approval.connectorId === null && (approval.tool === "remember" || approval.tool === "forget");
  // Browser cards (W-07): the page, the action in words and the site. "Tillåt alltid" means on
  // this site (a site rule), and a vault fill asks every time (A-02).
  const browser = approval.browser;
  const bots = useBots();
  const botName = substituteFor?.botName ?? bots.data?.find((b) => b.id === approval.botId)?.name ?? "Boten";
  const isSkillProposal = approval.tool === "propose_skill";
  // The leak guard (web_fetch / browser_open after outside content): the full address, prominently.
  const addressGuard = approval.reason === "external_content" && (approval.tool === "web_fetch" || approval.tool === "browser_open");
  const guardedUrl = addressGuard && typeof approval.arguments.url === "string" ? approval.arguments.url : null;
  // A skill in use makes this tool ask every time; "allow always" would only cover this call.
  const skillAsk = approval.reason === "skill";
  // Tillåt inom gränser: the call broke a limit, and the hub put which one first ("Utanför gränsen: …").
  const outsideLimits = approval.reason === "rule" && approval.summary.startsWith("Utanför gränsen:");
  const noteFirst = askedByOther || skillAsk || outsideLimits || approval.reason === "external_content";
  // G-08: someone logged in through a hand-over (BankID or the like): every browser action asks until the owner
  // logs out of the site, and the hub counts "allow always" as once, so it is not offered.
  const strongLogin = approval.reason === "strong_login";
  // An app tool no admin has reviewed (new, or changed since the review) asks every time: the hub counts "allow always" as once.
  const botTool = findBotTool(tools.data, approval.tool);
  const unreviewed = approval.connectorId !== null && botTool?.reviewed === false;
  const noAlways =
    asSubstitute || approval.reason !== "rule" || isSkillProposal || outsideLimits || unreviewed || browser?.action === "fill_login";
  const split = noteFirst ? approval.summary.indexOf("\n\n") : -1;
  const note = split === -1 ? null : approval.summary.slice(0, split);
  const [headline, ...rest] = (split === -1 ? approval.summary : approval.summary.slice(split + 2)).split("\n");
  // The hub describes the actual note being replaced/archived, or the model names behind the IDs.
  const showSummary = (isModelProposal || isMemoryProposal) && rest.length > 0 && !approval.editedArguments;
  const outcome = outcomeText(toolCall);
  // The skill's name comes with the run (the note is written here, with the tool's title).
  const skillRun = useRunDetail(skillAsk && !asSubstitute ? approval.runId : null);
  const skillName = skillRun.data?.run.skillName ?? null;
  const unknownAsk = new Set(isSkillProposal && tools.data ? strList(approval.arguments.askTools).filter((t) => !findBotTool(tools.data, t)) : []);

  const startEdit = () => {
    const d: Record<string, string> = {};
    for (const [k, v] of orderedEntries(approval.arguments)) {
      // The hub binds the approved audience, previous revision and expiry to the card.
      if (isMemoryProposal && k !== "text") continue;
      d[k] = displayValue(v);
    }
    setDrafts(d);
    setError(null);
    setFieldErrors({});
    setEditing(true);
  };

  const decide = async (decision: ApprovalDecision, withEdits: boolean) => {
    setError(null);
    setFieldErrors({});
    let args: JsonObject | undefined;
    if (withEdits) {
      const parsed = parseEdited(drafts, approval.arguments, parameters);
      if (Object.keys(parsed.errors).length > 0) {
        setFieldErrors(parsed.errors);
        setError("Rätta de markerade fälten.");
        return;
      }
      args = parsed.args;
    }
    setBusy(decision);
    try {
      const res = await api.decide(approval.id, args ? { decision, arguments: args } : { decision });
      upsertApproval(qc, res.approval);
      setEditing(false);
      if (decision === "allow_always") void refresh(qc, { queryKey: qk.tools(approval.botId) });
    } catch (err) {
      const message = errorMessage(err);
      // The hub checks edited arguments against the tool's schema: show its answer at the field.
      if (withEdits && err instanceof ApiError && err.fields.length > 0) {
        setFieldErrors(fieldErrorsOf(err.fields, Object.keys(drafts)));
      }
      setError(message);
      if (!(err instanceof ApiError && err.status === 400)) {
        void refresh(qc, { queryKey: approval.exchangeId
            ? qk.exchange(approval.exchangeId)
            : approval.groupId
              ? qk.groupMessages(approval.groupId)
              : qk.messages(approval.botId),
        });
        void refresh(qc, { queryKey: qk.inbox });
      }
    } finally {
      setBusy(null);
    }
  };

  const titleId = `approval-${approval.id}-title`;

  // ask_owner: a question with answers as buttons, not an approval.
  if (approval.choice) return <ChoiceCard approval={approval} choice={approval.choice} context={context} substituteFor={substituteFor} />;

  if (approval.status === "cancelled" && approval.closedByMessage) {
    return <ClosedByMessageCard approval={approval} name={name} headline={headline ?? approval.summary} titleId={titleId} context={context} />;
  }

  return (
    <section
      aria-labelledby={titleId}
      data-testid="approval-card"
      data-status={displayedStatus(approval)}
      data-approval-id={approval.id}
      className={`overflow-hidden rounded-xl border bg-surface ${
        pending ? "border-attention-line/70 shadow-card" : "border-line"
      }`}
    >
      {context}
      <header
        className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 ${
          pending ? "bg-attention-soft" : "bg-surface-2"
        }`}
      >
        <ShieldAlert className={`size-4 shrink-0 ${pending ? "text-attention" : "text-text-3"}`} aria-hidden />
        <h3 id={titleId} className="min-w-0 flex-1 text-[13.5px] font-semibold">
          {pending
            ? browser
              ? `${botName} vill göra något i webbläsaren`
              : asSubstitute
                ? `${botName} vill göra något som kräver ${genitive(substituteFor.ownerName)} godkännande`
                : "Boten vill göra något som kräver ditt godkännande"
            : `Godkännande · ${name}`}
        </h3>
        <StatusBadge approval={approval} />
      </header>

      <div className="flex flex-col gap-3 px-5 py-4">
        {askedByOther && (
          <div
            className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] text-text-2"
            data-testid="asked-by-other-note"
          >
            <MessagesSquare className="mt-0.5 size-3.5 shrink-0 text-text-3" aria-hidden />
            <span>
              {note ?? "Boten svarar på en fråga från en kollegas bot och vill göra det här med dina verktyg och behörigheter."}
            </span>
          </div>
        )}
        {outsideLimits && note && (
          <div className="flex items-start gap-2 rounded-lg border border-attention-line bg-attention-soft px-3 py-2 text-[13.5px] text-text" data-testid="outside-limits-note">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-attention" aria-hidden />
            <span className="[overflow-wrap:anywhere]">{note}</span>
          </div>
        )}
        {skillAsk && (
          <div className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] text-text-2" data-testid="skill-ask-note">
            <GraduationCap className="mt-0.5 size-3.5 shrink-0 text-text-3" aria-hidden />
            <span>
              {skillName
                ? `Uppdraget använder färdigheten ”${skillName}”, som kräver ditt godkännande för ${name} varje gång.`
                : `Uppdraget använder en färdighet som kräver ditt godkännande för ${name} varje gång.`}
            </span>
          </div>
        )}
        {guardedUrl ? (
          <div className="flex flex-col gap-1.5 rounded-lg border border-attention-line bg-attention-soft px-3 py-2.5" data-testid="address-guard">
            <p className="flex items-start gap-2 text-[13.5px] text-text">
              <GlobeLock className="mt-0.5 size-3.5 shrink-0 text-attention" aria-hidden />
              <span>
                {botName} har själv byggt den här adressen efter att ha läst innehåll utifrån. En adress kan föra ut uppgifter, så boten frågar först.
              </span>
            </p>
            <p className="font-mono text-[13.5px] break-all text-text select-all" data-testid="address-guard-url">
              {guardedUrl}
            </p>
          </div>
        ) : (
          approval.reason === "external_content" &&
          note && (
            <div className="flex items-start gap-2 rounded-lg border border-attention-line bg-attention-soft px-3 py-2 text-[13.5px] text-text" data-testid="external-content-note">
              <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-attention" aria-hidden />
              <span className="whitespace-pre-wrap">{note}</span>
            </div>
          )
        )}
        <div>
          <p className="text-[15px] leading-snug font-semibold" data-testid="approval-summary">
            {browser ? browserActionHeadline(browser) : isSkillProposal ? "Boten föreslår en ny färdighet" : headline}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge>
              <span data-testid="approval-tool">{name}</span>
            </Badge>
            {approval.categories.map((c) => (
              <Badge key={c} tone="attention">
                {/* A reviewed app tool that stays inside the app (its server says so): the category stays, only the words change. */}
                {c === "send_external" && approval.connectorInternal && approval.connectorName
                  ? `Ändrar i ${approval.connectorName}`
                  : CATEGORY_LABELS[c]}
              </Badge>
            ))}
          </div>
          {rest.length > 0 && !isRoutineProposal && !isSkillProposal && !showSummary && !browser && <span className="sr-only">{rest.join(" ")}</span>}
        </div>

        {editing ? (
          <div className="flex flex-col gap-3" data-testid="approval-edit">
            {Object.entries(drafts).map(([key, value]) => {
              const id = `edit-${approval.id}-${key}`;
              const original = approval.arguments[key];
              const kind = fieldKind(parameters, key, original);
              const long = kind === "json" || isLongValue(key, original);
              const fieldError = fieldErrors[key];
              const set = (v: string) => setDrafts({ ...drafts, [key]: v });
              const common = {
                id,
                value,
                "aria-invalid": fieldError ? true : undefined,
                "aria-describedby": fieldError ? `${id}-error` : undefined,
                className: fieldError ? "border-danger" : undefined,
              };
              return (
                <div key={key} className="flex flex-col gap-1" data-edit-field={key}>
                  <label htmlFor={id} className="text-[13px] text-text-3">
                    {argLabel(key)}
                    {kind === "json" && <span className="ml-1.5 text-text-3">(JSON)</span>}
                  </label>
                  {kind === "boolean" ? (
                    <Select {...common} onChange={(e) => set(e.target.value)}>
                      <option value="true">Ja</option>
                      <option value="false">Nej</option>
                    </Select>
                  ) : long ? (
                    <TextArea
                      {...common}
                      rows={kind === "json" ? Math.min(14, Math.max(3, value.split("\n").length)) : 5}
                      spellCheck={kind !== "json"}
                      className={`${kind === "json" ? "font-mono text-[13px]" : ""} ${fieldError ? "border-danger" : ""}`}
                      onChange={(e) => set(e.target.value)}
                    />
                  ) : (
                    <TextInput {...common} inputMode={kind === "number" ? "decimal" : undefined} onChange={(e) => set(e.target.value)} />
                  )}
                  {fieldError && (
                    <p id={`${id}-error`} role="alert" className="text-xs text-danger" data-testid="field-error">
                      {fieldError}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        ) : browser ? (
          <BrowserApprovalView browser={browser} botName={botName} />
        ) : isRoutineProposal && rest.length > 0 ? (
          <RoutineProposalView lines={rest} />
        ) : showSummary ? (
          <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
            data-testid={isModelProposal ? "model-proposal" : "memory-proposal"}>{rest.join("\n")}</p>
        ) : isMemoryProposal && approval.tool === "remember" && approval.editedArguments ? (
          <ArgumentsView args={{ text: executedArgs.text }} previous={{ text: approval.arguments.text }} />
        ) : isSkillProposal ? (
          <SkillProposalView botId={approval.botId} args={pending ? approval.arguments : executedArgs} unknownTools={unknownAsk} />
        ) : (
          <ArgumentsView args={pending ? approval.arguments : executedArgs} previous={pending ? null : approval.editedArguments ? approval.arguments : null} />
        )}

        {!pending && (
          <div className="flex flex-col gap-0.5 text-[13px] text-text-2">
            {approval.decidedAt && (
              <span>
                {APPROVAL_STATUS_LABELS[displayedStatus(approval)]}
                {approval.decidedAsSubstitute && approval.decidedByName ? (
                  <span data-testid="approval-decided-by"> av {approval.decidedByName} (ersättare)</span>
                ) : null}{" "}
                {formatWhen(approval.decidedAt)}
                {approval.editedArguments
                  ? approval.decidedAsSubstitute
                    ? " · uppgifterna ändrades innan det tilläts"
                    : " · du ändrade uppgifterna innan du tillät"
                  : ""}
              </span>
            )}
            {approval.resolutionNote && <span>{approval.resolutionNote}</span>}
            {outcome && <span className={outcome.tone === "error" ? "text-danger" : "text-ok"}>{outcome.text}</span>}
          </div>
        )}

        <ErrorText error={error} />

        {pending && !editing && (
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" data-testid="approval-actions">
            <Button
              variant="primary"
              className="h-12 sm:h-9"
              disabled={busy !== null}
              onClick={() => void decide("allow_once", false)}
            >
              <Check className="size-4" aria-hidden />
              Tillåt en gång
            </Button>
            <Button
              variant="secondary"
              className="h-12 border-text/70 font-semibold sm:h-9"
              disabled={busy !== null}
              onClick={() => void decide("deny", false)}
            >
              <X className="size-4" aria-hidden />
              Neka
            </Button>
            {/* No rule is saved when a colleague's bot asked: every such action is asked. */}
            {!noAlways && (
              <Button
                className={`h-12 sm:h-9 ${browser ? "col-span-2 sm:col-span-1" : ""}`}
                disabled={busy !== null}
                onClick={() => void decide("allow_always", false)}
                data-testid="approval-allow-always"
              >
                <CheckCheck className="size-4" aria-hidden />
                {browser ? `Tillåt alltid på ${browser.domain}` : "Tillåt alltid"}
              </Button>
            )}
            {/* A browser card is approved exactly as shown (page, element, text): nothing to edit. */}
            {!browser && !isModelProposal && !(isMemoryProposal && approval.tool === "forget") && (
              <Button className={`h-12 sm:h-9 ${noAlways ? "col-span-2 sm:col-span-1" : ""}`} variant="ghost" disabled={busy !== null} onClick={startEdit}>
                <Pencil className="size-4" aria-hidden />
                Ändra
              </Button>
            )}
          </div>
        )}
        {pending && !editing && (
          <p className="text-xs text-text-3" data-testid="approval-hint">
            {asSubstitute
              ? `Du beslutar som ersättare för ${substituteFor.ownerName}. Du kan tillåta en gång eller neka, men inte ”Tillåt alltid”: sådana regler bestämmer ${substituteFor.ownerName} själv.`
              : isSkillProposal
              ? "Färdigheten sparas först när du tillåter den, och bara så som den står här. Du kan ändra den under Kunskap efteråt."
              : isModelProposal
              ? "Modellvalen gäller den här boten från nästa uppdrag. Du kan ändra dem i botens inställningar."
              : skillAsk
                ? "Färdigheten kräver att boten frågar varje gång, så det finns ingen ”Tillåt alltid”."
                : addressGuard
                  ? "Godkänn bara om du känner igen adressen. Ett godkännande gäller bara den här adressen, den här gången."
                  : approval.reason === "external_content"
                    ? isMemoryProposal
                      ? "Boten har läst innehåll utifrån. Ditt godkännande gäller bara den här ändringen i minnet."
                      : "Boten har läst innehåll utifrån. Ditt godkännande gäller bara den här gången."
                  : strongLogin
                    ? `${browser?.strongLogin?.note ?? "Någon har loggat in på sajten åt boten – varje handling frågar."} Det finns ingen ”Tillåt alltid” så länge inloggningen finns kvar.`
                  : browser?.action === "fill_login"
              ? "Inloggningen är inställd på att fråga varje gång, så det finns ingen ”Tillåt alltid”. Du ändrar det under Valv i inställningarna."
              : browser && !noAlways
                ? `”Tillåt alltid på ${browser.domain}” låter ${botName} klicka, skriva och trycka tangenter på ${browser.domain} utan att fråga igen. Du tar bort sajten under Inställningar → Webbläsare i botens panel.`
                : confirmOnly
              ? isRoutineProposal
                ? "Rutinen sparas först när du tillåter den. Du kan ändra eller pausa den under Rutiner efteråt."
                : "Boten frågar alltid först här, så det finns ingen ”Tillåt alltid”."
              : askedByOther
              ? "När boten svarar en kollegas bot frågar den alltid först, så här finns ingen ”Tillåt alltid”."
              : outsideLimits
              ? "Anropet ligger utanför gränserna, så det finns ingen ”Tillåt alltid”. Gränserna gäller som förut."
              : unreviewed
              ? "Verktyget är inte granskat av en admin ännu, så det frågar varje gång och det finns ingen ”Tillåt alltid”."
              : "”Tillåt alltid” sparar en regel så att den här boten gör detta utan att fråga nästa gång."}
          </p>
        )}
        {pending && editing && (
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <Button
              variant="primary"
              className="h-12 sm:h-9"
              disabled={busy !== null}
              onClick={() => void decide("allow_once", true)}
            >
              <Check className="size-4" aria-hidden />
              Tillåt med ändringarna
            </Button>
            <Button className="h-12 sm:h-9" disabled={busy !== null} onClick={() => setEditing(false)}>
              Avbryt ändring
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

/** Memoized: a streaming answer re-renders the transcript many times a second, the cards above it need not. */
export const ApprovalCard = memo(ApprovalCardView);
