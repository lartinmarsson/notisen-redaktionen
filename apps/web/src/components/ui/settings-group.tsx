"use client";

import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";

/**
 * Summary first, details on demand: one line says what is set; it opens to edit.
 */
export function SettingsGroup({
  title,
  summary,
  icon,
  children,
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  testId,
}: {
  title: string;
  summary: React.ReactNode;
  icon?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
  /** Controlled: another part of the view can open this group (e.g. a link to it). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  testId?: string;
}) {
  const [own, setOwn] = useState(defaultOpen);
  const open = openProp ?? own;
  const setOpen = (v: boolean) => (onOpenChange ? onOpenChange(v) : setOwn(v));
  const id = useId();
  return (
    <section className="border-b border-line last:border-b-0" data-testid={testId} data-open={open}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 py-3 text-left hover:bg-surface-2/60"
        data-testid={testId ? `${testId}-toggle` : undefined}
      >
        {icon && <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface">{icon}</span>}
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-semibold">{title}</span>
          <span className="block truncate text-[12.5px] text-text-3" data-testid={testId ? `${testId}-summary` : undefined}>
            {summary}
          </span>
        </span>
        <ChevronRight className={`size-4 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open && (
        <div id={id} className="flex flex-col gap-4 pt-1 pb-5">
          {children}
        </div>
      )}
    </section>
  );
}
