"use client";

import {
  type ActionCategory,
  type AdminConnector,
  APPROVAL_CATEGORIES,
  type ConnectorTool,
  FORBIDDEN_CATEGORIES,
  type ToolClass,
} from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Lock, Quote } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { CATEGORY_LABELS } from "@/lib/labels";
import { qk, useConnectorTools } from "@/lib/queries";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";

type Draft = { toolClass: ToolClass; categories: ActionCategory[] };

const CLASS_OPTIONS: { value: ToolClass; label: string }[] = [
  { value: "read", label: "Läs" },
  { value: "write", label: "Skriv" },
];

function initialDraft(t: ConnectorTool): Draft {
  return t.reviewed
    ? { toolClass: t.toolClass, categories: t.categories }
    : { toolClass: t.suggestedClass, categories: t.suggestedCategories };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return a.toolClass === b.toolClass && [...a.categories].sort().join() === [...b.categories].sort().join();
}

const isForbidden = (c: ActionCategory) => (FORBIDDEN_CATEGORIES as readonly string[]).includes(c);

function ReviewRow({
  tool,
  draft,
  onDraft,
  selected,
  onSelect,
  onSave,
  saving,
}: {
  tool: ConnectorTool;
  draft: Draft;
  onDraft: (d: Draft) => void;
  selected: boolean;
  onSelect: (v: boolean) => void;
  onSave: () => void;
  saving: boolean;
}) {
  const dirty = !sameDraft(draft, { toolClass: tool.toolClass, categories: tool.categories });
  const forbidden = draft.categories.some(isForbidden);
  const toggle = (c: ActionCategory) =>
    onDraft({
      ...draft,
      categories: draft.categories.includes(c) ? draft.categories.filter((x) => x !== c) : [...draft.categories, c],
    });
  const checkboxId = `sel-${tool.id}`;
  const status = !tool.available
    ? { tone: "neutral" as const, text: "Erbjuds inte längre" }
    : tool.reviewed
      ? { tone: "ok" as const, text: "Godkänd" }
      : tool.changedSinceReview
        ? { tone: "attention" as const, text: "Ändrad – godkänn igen" }
        : { tone: "attention" as const, text: "Inte godkänd" };

  return (
    <li
      className={`flex flex-col gap-2 py-3 ${selected ? "bg-accent-soft/40" : ""}`}
      data-testid="review-row"
      data-tool={tool.name}
      data-tool-id={tool.id}
      data-reviewed={tool.reviewed}
    >
      <div className="flex items-start gap-2.5">
        <input
          id={checkboxId}
          type="checkbox"
          className="mt-1 size-4 shrink-0 accent-[var(--color-accent)]"
          checked={selected}
          onChange={(e) => onSelect(e.target.checked)}
          aria-label={`Välj ${tool.name}`}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <label htmlFor={checkboxId} className="text-[13.5px] font-semibold [overflow-wrap:anywhere]">
              {tool.title ?? tool.name}
            </label>
            {tool.title && <code className="text-xs text-text-3">{tool.name}</code>}
            <Badge tone={status.tone}>
              <span data-testid="review-status">{status.text}</span>
            </Badge>
          </div>
          <figure className="mt-1.5 rounded-md border border-line bg-surface-2 px-2.5 py-1.5">
            <figcaption className="flex items-center gap-1 text-[11px] font-medium tracking-wide text-text-3 uppercase">
              <Quote className="size-3" aria-hidden />
              Serverns egen beskrivning (inte kontrollerad)
            </figcaption>
            <blockquote className="mt-0.5 line-clamp-4 text-[12.5px] leading-snug text-text-2 [overflow-wrap:anywhere]" title={tool.description}>
              {tool.description || "(ingen beskrivning)"}
            </blockquote>
            {tool.changedSinceReview && tool.previousDescription !== null && tool.previousDescription !== tool.description && (
              <div className="mt-1.5 border-t border-line pt-1.5" data-testid="previous-description">
                <span className="text-[11px] font-medium tracking-wide text-text-3 uppercase">När den godkändes senast</span>
                <p className="mt-0.5 line-clamp-4 text-[12.5px] leading-snug text-text-3 line-through [overflow-wrap:anywhere]">
                  {tool.previousDescription || "(ingen beskrivning)"}
                </p>
              </div>
            )}
            {tool.changedSinceReview && tool.previousDescription === tool.description && (
              <p className="mt-1 text-xs text-text-3">Beskrivningen är densamma; servern ändrade argumenten eller sina egna angivelser.</p>
            )}
          </figure>
          <p className="mt-1 text-xs text-text-3">
            Servern föreslår: {tool.suggestedClass === "read" ? "Läs" : "Skriv"}
            {tool.suggestedCategories.length > 0 && ` · ${tool.suggestedCategories.map((c) => CATEGORY_LABELS[c]).join(", ")}`}
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-2 pl-6.5">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label={`Klass för ${tool.name}`}
            value={draft.toolClass}
            options={CLASS_OPTIONS}
            onChange={(v) =>
              onDraft({
                toolClass: v,
                // Skriv starts with "sends outside" chosen; the admin can untick it.
                categories:
                  v === "write" && !draft.categories.some((c) => !isForbidden(c))
                    ? [...draft.categories, "send_external"]
                    : draft.categories,
              })
            }
            testId="review-class"
          />
          <div className="flex flex-wrap gap-1" role="group" aria-label={`Kategorier för ${tool.name}`}>
            {(APPROVAL_CATEGORIES as readonly ActionCategory[]).map((c) => (
              <CategoryChip key={c} category={c} on={draft.categories.includes(c)} onToggle={() => toggle(c)} />
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`Aldrig tillåtet för ${tool.name}`}>
          <span className="mr-1 flex items-center gap-1 text-xs text-text-3">
            <Lock className="size-3" aria-hidden />
            Aldrig tillåtet:
          </span>
          {(FORBIDDEN_CATEGORIES as readonly ActionCategory[]).map((c) => (
            <CategoryChip key={c} category={c} on={draft.categories.includes(c)} onToggle={() => toggle(c)} danger />
          ))}
        </div>
        {draft.toolClass === "write" && !draft.categories.some((c) => !isForbidden(c)) && !forbidden && (
          <p className="text-xs text-attention" data-testid="no-category-note">
            Utan kategori körs verktyget utan att fråga.
          </p>
        )}
        {forbidden && (
          <p className="text-xs font-medium text-danger" role="status">
            Ett verktyg i en aldrig tillåten kategori körs aldrig, oavsett regel eller godkännande.
          </p>
        )}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={tool.reviewed && !dirty ? "secondary" : "primary"}
            disabled={saving || (tool.reviewed && !dirty)}
            onClick={onSave}
            data-testid="save-review"
          >
            {saving && <Spinner className="size-3" />}
            {tool.reviewed ? (dirty ? "Spara ändring" : "Godkänd") : "Godkänn"}
          </Button>
        </div>
      </div>
    </li>
  );
}

function CategoryChip({
  category,
  on,
  onToggle,
  danger,
}: {
  category: ActionCategory;
  on: boolean;
  onToggle: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      data-chip={category}
      onClick={onToggle}
      className={`h-6 rounded-md border px-1.5 text-[11.5px] font-medium ${
        on
          ? danger
            ? "border-danger/40 bg-danger-soft text-danger"
            : "border-attention-line bg-attention-soft text-attention"
          : "border-line text-text-3 hover:text-text-2"
      }`}
    >
      {CATEGORY_LABELS[category]}
    </button>
  );
}

/** Per-tool review: class and categories, one at a time or in bulk for selected rows. */
export function ToolReview({ connector }: { connector: AdminConnector }) {
  const qc = useQueryClient();
  const tools = useConnectorTools(connector.id);
  // After a row is saved and leaves the list, keyboard focus moves on to the next row.
  const [focusNext, setFocusNext] = useState<string | null>(null);
  const [filter, setFilter] = useState<"todo" | "all">(connector.unreviewedCount > 0 ? "todo" : "all");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const all = tools.data ?? [];
  const shown = all.filter((t) => filter === "all" || (!t.reviewed && t.available));
  const draftOf = (t: ConnectorTool) => drafts[t.id] ?? initialDraft(t);
  const selectedTools = shown.filter((t) => selected.has(t.id));
  const bulkClass = selectedTools.length > 0 && selectedTools.every((t) => draftOf(t).toolClass === draftOf(selectedTools[0]!).toolClass)
    ? draftOf(selectedTools[0]!).toolClass
    : null;

  useEffect(() => {
    if (!focusNext || saving.size > 0) return;
    const el = document.querySelector<HTMLElement>(`[data-testid="review-row"][data-tool-id="${focusNext}"] [role="radio"][aria-checked="true"]`);
    if (el) {
      el.focus();
      setFocusNext(null);
    }
  });

  const save = async (list: ConnectorTool[], next: string | null = null) => {
    setError(null);
    setSaving(new Set(list.map((t) => t.id)));
    try {
      for (const t of list) {
        const d = draftOf(t);
        await api.admin.reviewTool(connector.id, t.id, { toolClass: d.toolClass, categories: d.categories, reviewed: true });
      }
      setDrafts((old) => {
        const next = { ...old };
        for (const t of list) delete next[t.id];
        return next;
      });
      setSelected(new Set());
      setFocusNext(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(new Set());
      void qc.invalidateQueries({ queryKey: qk.admin.connectorTools(connector.id) });
      void qc.invalidateQueries({ queryKey: qk.admin.connectors });
    }
  };

  if (tools.isPending) return <Spinner className="size-4 text-text-3" label="Laddar verktyg" />;
  if (tools.error) return <p role="alert" className="text-sm text-danger">{errorMessage(tools.error)}</p>;

  return (
    <div className="flex flex-col gap-3" data-testid="tool-review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h5 className="text-[13.5px] font-semibold">Godkänn verktyg</h5>
        <Segmented
          label="Visa"
          value={filter}
          onChange={(v) => {
            setFilter(v);
            setSelected(new Set());
          }}
          options={[
            { value: "todo", label: `Att godkänna (${all.filter((t) => !t.reviewed && t.available).length})` },
            { value: "all", label: `Alla (${all.length})` },
          ]}
        />
      </div>
      <p className="text-[12.5px] text-text-2">
        Sätt Läs för verktyg som bara hämtar uppgifter, och Skriv med rätt kategorier för allt som ändrar, skickar eller
        raderar. Beskrivningen kommer från servern och kan vara fel – bedöm vad verktyget faktiskt kan göra.
      </p>

      <div
        className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2"
        data-testid="bulk-bar"
      >
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-accent)]"
            checked={shown.length > 0 && selectedTools.length === shown.length}
            ref={(el) => {
              if (el) el.indeterminate = selectedTools.length > 0 && selectedTools.length < shown.length;
            }}
            onChange={(e) => setSelected(e.target.checked ? new Set(shown.map((t) => t.id)) : new Set())}
            aria-label="Välj alla som visas"
          />
          {selectedTools.length > 0 ? `${selectedTools.length} valda` : "Välj alla"}
        </label>
        {selectedTools.length > 0 && (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={saving.size > 0}
              onClick={() => void save(selectedTools)}
              data-testid="bulk-review"
            >
              {/* Mixed classes: each tool keeps the class its row shows (the server's suggestion until changed). */}
              {bulkClass === null
                ? `Godkänn ${selectedTools.length} som de står (${selectedTools.filter((t) => draftOf(t).toolClass === "read").length} Läs, ${selectedTools.filter((t) => draftOf(t).toolClass === "write").length} Skriv)`
                : `Markera ${selectedTools.length} som godkända (${bulkClass === "read" ? "Läs" : "Skriv"})`}
            </Button>
            <span className="text-xs text-text-3">Varje verktyg sparas med sin klass och sina kategorier.</span>
          </>
        )}
      </div>
      <ErrorText error={error} />
      {shown.length === 0 ? (
        <p className="text-[13px] text-text-3">{filter === "todo" ? "Allt är godkänt." : "Inga verktyg."}</p>
      ) : (
        <ul className="divide-y divide-line">
          {shown.map((t) => (
            <ReviewRow
              key={t.id}
              tool={t}
              draft={draftOf(t)}
              onDraft={(d) => setDrafts({ ...drafts, [t.id]: d })}
              selected={selected.has(t.id)}
              onSelect={(v) => {
                const next = new Set(selected);
                if (v) next.add(t.id);
                else next.delete(t.id);
                setSelected(next);
              }}
              onSave={() => {
                const i = shown.indexOf(t);
                const next = filter === "todo" ? (shown[i + 1] ?? shown[i - 1]) : t;
                void save([t], next?.id ?? null);
              }}
              saving={saving.has(t.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
