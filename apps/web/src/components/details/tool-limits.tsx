"use client";

import { limitText, MAX_TOOL_LIMITS, type JsonObject, type ToolLimit, type ToolLimitOp } from "@redaktionen/shared";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { LIMIT_OP_LABELS, LIMIT_OP_ORDER } from "@/lib/labels";
import { Button, IconButton } from "../ui/button";
import { ErrorText, Select, TextInput } from "../ui/field";

/** "Utan att fråga när rabatt ≤ 10 och to slutar på @notisen.se". */
export function limitsSentence(limits: readonly ToolLimit[]): string {
  return `Utan att fråga när ${limits.map(limitText).join(" och ")}`;
}

/** The arguments a limit can be put on: the schema's fields, and the fields of an object field as "a.b". */
export function limitArgs(parameters: JsonObject | undefined): string[] {
  const props = (s: unknown): Record<string, unknown> =>
    s && typeof s === "object" && !Array.isArray(s) && typeof (s as JsonObject).properties === "object" && (s as JsonObject).properties
      ? ((s as JsonObject).properties as Record<string, unknown>)
      : {};
  const out: string[] = [];
  for (const [name, schema] of Object.entries(props(parameters))) {
    out.push(name);
    for (const sub of Object.keys(props(schema))) out.push(`${name}.${sub}`);
  }
  return out;
}

interface Row {
  arg: string;
  op: ToolLimitOp;
  value: string;
}

const isNumberOp = (op: ToolLimitOp) => op === "max" || op === "min";

function toRow(l: ToolLimit): Row {
  return { arg: l.arg, op: l.op, value: "value" in l ? String(l.value) : l.values.join(", ") };
}

/** A row as a limit, or a Swedish problem. */
function toLimit(r: Row): ToolLimit | string {
  if (!r.arg) return "Välj ett argument på varje rad.";
  if (isNumberOp(r.op)) {
    const n = Number(r.value.replace(/[\s ]/g, "").replace(",", "."));
    if (!r.value.trim() || !Number.isFinite(n)) return `Skriv ett tal för ${r.arg}.`;
    return { arg: r.arg, op: r.op, value: n };
  }
  const values = r.value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (!values.length) return `Skriv minst ett värde för ${r.arg}.`;
  return { arg: r.arg, op: r.op as Exclude<ToolLimitOp, "max" | "min">, values };
}

/**
 * Tillåt inom gränser: one row per condition – argument, condition, value. Text values are
 * separated by commas ("@notisen.se, @example.com"). Saves with rule allow_within.
 */
export function ToolLimitsEditor({
  limits,
  parameters,
  toolLabel,
  onSave,
  onCancel,
}: {
  limits: readonly ToolLimit[];
  parameters: JsonObject | undefined;
  toolLabel: string;
  onSave: (limits: ToolLimit[]) => Promise<string | null>;
  onCancel: () => void;
}) {
  const args = limitArgs(parameters);
  const [rows, setRows] = useState<Row[]>(() => (limits.length ? limits.map(toRow) : [{ arg: args[0] ?? "", op: "max", value: "" }]));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const save = async () => {
    const out: ToolLimit[] = [];
    for (const r of rows) {
      const l = toLimit(r);
      if (typeof l === "string") return setError(l);
      out.push(l);
    }
    if (!out.length) return setError("Lägg till minst ett villkor.");
    setBusy(true);
    setError(await onSave(out));
    setBusy(false);
  };

  return (
    <div className="mt-1 flex flex-col gap-2 rounded-lg border border-line bg-surface-2/50 px-3 py-2.5" data-testid="tool-limits-editor">
      <p className="text-xs text-text-2">
        Alla villkor måste vara uppfyllda för att boten ska få använda {toolLabel} direkt. Om en gräns överskrids krävs godkännande. I Kör fritt hoppar boten då över steget.
      </p>
      <ul className="flex flex-col gap-1.5">
        {rows.map((r, i) => (
          <li key={i} className="flex flex-wrap items-center gap-1.5" data-testid="tool-limit-row">
            <Select
              aria-label="Argument"
              className="h-8 w-auto pr-7 text-[13px] [field-sizing:content]"
              value={r.arg}
              onChange={(e) => set(i, { arg: e.target.value })}
              data-testid="tool-limit-arg"
            >
              {!args.includes(r.arg) && <option value={r.arg}>{r.arg || "Välj argument"}</option>}
              {args.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Villkor"
              className="h-8 w-auto pr-7 text-[13px] [field-sizing:content]"
              value={r.op}
              onChange={(e) => set(i, { op: e.target.value as ToolLimitOp })}
              data-testid="tool-limit-op"
            >
              {LIMIT_OP_ORDER.map((op) => (
                <option key={op} value={op}>
                  {LIMIT_OP_LABELS[op]}
                </option>
              ))}
            </Select>
            <TextInput
              aria-label="Värde"
              className="h-8 min-w-0 flex-1 basis-32 text-[13px]"
              inputMode={isNumberOp(r.op) ? "decimal" : "text"}
              placeholder={isNumberOp(r.op) ? "t.ex. 10" : r.op === "ends_with" ? "t.ex. @notisen.se" : "ett eller flera, med komma emellan"}
              value={r.value}
              onChange={(e) => set(i, { value: e.target.value })}
              data-testid="tool-limit-value"
            />
            <IconButton label="Ta bort villkoret" size="sm" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <X className="size-3.5" aria-hidden />
            </IconButton>
          </li>
        ))}
      </ul>
      {rows.length < MAX_TOOL_LIMITS && (
        <button
          type="button"
          className="inline-flex items-center gap-1 self-start text-[13px] font-medium text-accent-text hover:underline"
          onClick={() => setRows([...rows, { arg: args[0] ?? "", op: "max", value: "" }])}
          data-testid="tool-limit-add"
        >
          <Plus className="size-3" aria-hidden />
          Lägg till villkor
        </button>
      )}
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void save()} data-testid="tool-limits-save">
          Spara gränser
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Avbryt
        </Button>
      </div>
    </div>
  );
}
