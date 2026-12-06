"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { TextInput } from "./field";

/**
 * "8", "830", "8.30", "08:30" → "08:30"; anything else → null. Always 24-hour time: a native
 * <input type="time"> follows the browser's language and shows "12:00 AM" in English browsers.
 */
export function parseTime(raw: string): string | null {
  const t = raw.trim().replace(/[.,]/g, ":");
  const m = t.match(/^(\d{1,2}):(\d{2})$/) ?? t.match(/^(\d{1,2})(\d{2})$/) ?? t.match(/^(\d{1,2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/**
 * A time of day in 24-hour form (tt:mm), whatever the browser's language. `onChange` gets the
 * normalised time whenever the text is a valid time; `onCommit` when the field is left with one.
 */
export function TimeInput({
  value,
  onChange,
  onCommit,
  className,
  ...rest
}: {
  value: string;
  onChange?: (time: string) => void;
  onCommit?: (time: string) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type">) {
  const [text, setText] = useState(value);
  // A new value from outside (saved, or reset) replaces the text unless it already says that.
  useEffect(() => {
    setText((t) => (parseTime(t) === value ? t : value));
  }, [value]);
  const invalid = text.trim() !== "" && parseTime(text) === null;
  return (
    <TextInput
      {...rest}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder="tt:mm"
      maxLength={5}
      className={cn("tabular w-[76px] text-center", invalid && "border-danger", className)}
      aria-invalid={invalid || undefined}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const t = parseTime(e.target.value);
        if (t) onChange?.(t);
      }}
      onBlur={(e) => {
        const t = parseTime(text);
        if (t) {
          setText(t);
          onCommit?.(t);
        } else setText(value);
        rest.onBlur?.(e);
      }}
    />
  );
}
