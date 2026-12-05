"use client";

import type { Approval, ApprovalDecision, JsonObject, ToolCall } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, CheckCheck, Pencil, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { APPROVAL_STATUS_LABELS, argLabel, CATEGORY_LABELS, toolName } from "@/lib/labels";
import { qk, upsertApproval, useTools } from "@/lib/queries";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, TextArea, TextInput } from "../ui/field";
import { ArgumentsView, displayValue, isLongValue, orderedEntries } from "./arguments-view";

type ParamSchema = { type?: string | string[] };

function paramType(parameters: JsonObject | undefined, key: string): string | undefined {
  const props = parameters?.properties;
  if (typeof props !== "object" || props === null) return undefined;
  const p = (props as Record<string, ParamSchema>)[key];
  const t = p?.type;
  return Array.isArray(t) ? t.find((x) => x !== "null") : t;
}

/** Turns the edit form's strings back into typed arguments. Throws a Swedish message. */
function parseEdited(drafts: Record<string, string>, original: JsonObject, parameters: JsonObject | undefined): JsonObject {
  const out: JsonObject = {};
  for (const [key, raw] of Object.entries(drafts)) {
    const type = paramType(parameters, key) ?? (typeof original[key] === "string" ? "string" : undefined);
    if (type === "string") out[key] = raw;
    else if (type === "number" || type === "integer") {
      const n = Number(raw.replace(",", "."));
      if (!Number.isFinite(n)) throw new Error(`${argLabel(key)} måste vara ett tal.`);
      out[key] = n;
    } else if (type === "boolean") out[key] = raw === "true";
    else {
      try {
        out[key] = JSON.parse(raw) as unknown;
      } catch {
        throw new Error(`${argLabel(key)} är inte giltig JSON.`);
      }
    }
  }
  return out;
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
    <Badge tone={tone} className="h-6 px-2 text-[12px]">
      {approval.status === "allowed_once" || approval.status === "allowed_always" ? (
        <Check className="size-3" aria-hidden />
      ) : approval.status === "denied" ? (
        <X className="size-3" aria-hidden />
      ) : null}
      {APPROVAL_STATUS_LABELS[approval.status]}
    </Badge>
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
 * The most important component in the product: exactly what will happen, and four equally
 * sized choices. Resolved cards stay in the transcript showing the decision.
 */
export function ApprovalCard({
  approval,
  toolCall,
  context,
}: {
  approval: Approval;
  toolCall?: ToolCall | undefined;
  /** Shown above the card in lists outside the chat (bot name, link). */
  context?: React.ReactNode;
}) {
  const qc = useQueryClient();
  const tools = useTools(approval.botId);
  const parameters = tools.data?.find((t) => t.name === approval.tool)?.parameters;
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = approval.status === "pending";
  const executedArgs = approval.editedArguments ?? approval.arguments;
  const [headline, ...rest] = approval.summary.split("\n");
  const outcome = outcomeText(toolCall);

  const startEdit = () => {
    const d: Record<string, string> = {};
    for (const [k, v] of orderedEntries(approval.arguments)) d[k] = displayValue(v);
    setDrafts(d);
    setError(null);
    setEditing(true);
  };

  const decide = async (decision: ApprovalDecision, withEdits: boolean) => {
    setError(null);
    let args: JsonObject | undefined;
    if (withEdits) {
      try {
        args = parseEdited(drafts, approval.arguments, parameters);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Ogiltiga värden.");
        return;
      }
    }
    setBusy(decision);
    try {
      const res = await api.decide(approval.id, args ? { decision, arguments: args } : { decision });
      upsertApproval(qc, res.approval);
      setEditing(false);
      if (decision === "allow_always") void qc.invalidateQueries({ queryKey: qk.tools(approval.botId) });
    } catch (err) {
      setError(errorMessage(err));
      void qc.invalidateQueries({ queryKey: qk.approvals(approval.botId) });
    } finally {
      setBusy(null);
    }
  };

  const titleId = `approval-${approval.id}-title`;

  return (
    <section
      aria-labelledby={titleId}
      data-testid="approval-card"
      data-status={approval.status}
      data-approval-id={approval.id}
      className={`overflow-hidden rounded-xl border bg-surface ${
        pending ? "border-attention-line shadow-pop" : "border-line"
      }`}
    >
      {context}
      <header
        className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 ${
          pending ? "bg-attention-soft" : "bg-surface-2"
        }`}
      >
        <ShieldAlert className={`size-4 shrink-0 ${pending ? "text-attention" : "text-text-3"}`} aria-hidden />
        <h3 id={titleId} className="min-w-0 flex-1 text-[13px] font-semibold">
          {pending ? "Boten vill göra något som kräver ditt godkännande" : `Godkännande · ${toolName(approval.tool)}`}
        </h3>
        <StatusBadge approval={approval} />
      </header>

      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div>
          <p className="text-[15px] leading-snug font-semibold" data-testid="approval-summary">
            {headline}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge>{toolName(approval.tool)}</Badge>
            {approval.categories.map((c) => (
              <Badge key={c} tone="attention">
                {CATEGORY_LABELS[c]}
              </Badge>
            ))}
          </div>
          {rest.length > 0 && <span className="sr-only">{rest.join(" ")}</span>}
        </div>

        {editing ? (
          <div className="flex flex-col gap-3" data-testid="approval-edit">
            {Object.entries(drafts).map(([key, value]) => {
              const id = `edit-${approval.id}-${key}`;
              const long = isLongValue(key, approval.arguments[key]);
              return (
                <div key={key} className="flex flex-col gap-1">
                  <label htmlFor={id} className="text-[12.5px] text-text-3">
                    {argLabel(key)}
                  </label>
                  {long ? (
                    <TextArea
                      id={id}
                      rows={5}
                      value={value}
                      onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
                    />
                  ) : (
                    <TextInput id={id} value={value} onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })} />
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <ArgumentsView args={pending ? approval.arguments : executedArgs} previous={pending ? null : approval.editedArguments ? approval.arguments : null} />
        )}

        {!pending && (
          <div className="flex flex-col gap-0.5 text-[12.5px] text-text-2">
            {approval.decidedAt && (
              <span>
                {APPROVAL_STATUS_LABELS[approval.status]} {formatWhen(approval.decidedAt)}
                {approval.editedArguments ? " · du ändrade uppgifterna innan du tillät" : ""}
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
            <Button className="h-12 sm:h-9" disabled={busy !== null} onClick={() => void decide("allow_always", false)}>
              <CheckCheck className="size-4" aria-hidden />
              Tillåt alltid
            </Button>
            <Button className="h-12 sm:h-9" variant="ghost" disabled={busy !== null} onClick={startEdit}>
              <Pencil className="size-4" aria-hidden />
              Ändra
            </Button>
          </div>
        )}
        {pending && !editing && (
          <p className="text-xs text-text-3">
            ”Tillåt alltid” sparar en regel så att den här boten gör detta utan att fråga nästa gång.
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
