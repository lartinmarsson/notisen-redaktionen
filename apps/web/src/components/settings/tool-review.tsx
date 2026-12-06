"use client";

import {
  type ActionCategory,
  type AdminConnector,
  APPROVAL_CATEGORIES,
  type ConnectorTool,
  FORBIDDEN_CATEGORIES,
  type ToolClass,
} from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Quote } from "lucide-react";
import { useMemo, useState } from "react";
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

/**
 * Tools whose description, schema or annotations changed since an admin reviewed them. The
 * tool itself carries no marker (the hub clears the review), so this reads the
 * `connector.tool_changed` events (payload.wasReviewed) from the admin log.
 */
function useChangedSinceReview(connectorId: string, extra: string[]): Set<string> {
  const events = useQuery({ queryKey: ["admin", "events", "recent"], queryFn: () => api.admin.events(200) });
  return useMemo(() => {
    const out = new Set(extra);
    const seen = new Set<string>();
    // Newest first: the latest event per tool decides.
    for (const e of events.data?.events ?? []) {
      if (e.objectId !== connectorId) continue;
      if (e.type !== "connector.tool_changed" && e.type !== "connector.tool_reviewed") continue;
      const tool = typeof e.payload.tool === "string" ? e.payload.tool : null;
      if (!tool || seen.has(tool)) continue;
      seen.add(tool);
      if (e.type === "connector.tool_changed" && e.payload.wasReviewed === true) out.add(tool);
    }
    return out;
  }, [events.data, connectorId, extra]);
}

function ReviewRow({
  tool,
  draft,
  onDraft,
  selected,
  onSelect,
  changed,
  onSave,
  saving,
}: {
  tool: ConnectorTool;
  draft: Draft;
  onDraft: (d: Draft) => void;
  selected: boolean;
  onSelect: (v: boolean) => void;
  changed: boolean;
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
      ? { tone: "ok" as const, text: "Granskad" }
      : changed
        ? { tone: "attention" as const, text: "Ändrad – granska igen" }
        : { tone: "attention" as const, text: "Inte granskad" };

  return (
    <li
      className={`flex flex-col gap-2 py-3 ${selected ? "bg-accent-soft/40" : ""}`}
      data-testid="review-row"
      data-tool={tool.name}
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
            onChange={(v) => onDraft({ ...draft, toolClass: v })}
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
            {tool.reviewed ? (dirty ? "Spara ändring" : "Granskad") : "Markera som granskad"}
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
export function ToolReview({ connector, changedTools }: { connector: AdminConnector; changedTools: string[] }) {
  const qc = useQueryClient();
  const tools = useConnectorTools(connector.id);
  const changed = useChangedSinceReview(connector.id, changedTools);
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

  const save = async (list: ConnectorTool[]) => {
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
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(new Set());
      void qc.invalidateQueries({ queryKey: qk.admin.connectorTools(connector.id) });
      void qc.invalidateQueries({ queryKey: qk.admin.connectors });
      void qc.invalidateQueries({ queryKey: ["admin", "events", "recent"] });
    }
  };

  if (tools.isPending) return <Spinner className="size-4 text-text-3" label="Laddar verktyg" />;
  if (tools.error) return <p role="alert" className="text-sm text-danger">{errorMessage(tools.error)}</p>;

  return (
    <div className="flex flex-col gap-3" data-testid="tool-review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h5 className="text-[13.5px] font-semibold">Granska verktyg</h5>
        <Segmented
          label="Visa"
          value={filter}
          onChange={(v) => {
            setFilter(v);
            setSelected(new Set());
          }}
          options={[
            { value: "todo", label: `Att granska (${all.filter((t) => !t.reviewed && t.available).length})` },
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
              disabled={bulkClass === null || saving.size > 0}
              onClick={() => void save(selectedTools)}
              data-testid="bulk-review"
            >
              {bulkClass === null
                ? "Valda har olika klass"
                : `Markera ${selectedTools.length} som granskade (${bulkClass === "read" ? "Läs" : "Skriv"})`}
            </Button>
            <span className="text-xs text-text-3">Varje verktyg sparas med sin klass och sina kategorier.</span>
          </>
        )}
      </div>
      <ErrorText error={error} />
      {shown.length === 0 ? (
        <p className="text-[13px] text-text-3">{filter === "todo" ? "Allt är granskat." : "Inga verktyg."}</p>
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
              changed={changed.has(t.name)}
              onSave={() => void save([t])}
              saving={saving.has(t.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
