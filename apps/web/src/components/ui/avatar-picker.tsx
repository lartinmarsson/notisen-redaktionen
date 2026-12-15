"use client";

import type { Avatar } from "@redaktionen/shared";
import { AVATAR_COLORS, AVATAR_SHAPES, BotAvatar, SHAPE_LABELS } from "./avatar";
import { TextInput } from "./field";

/** Shape + colour, or initial(s) + colour. */
export function AvatarPicker({ value, onChange, name, compact }: { value: Avatar; onChange: (a: Avatar) => void; name: string; compact?: boolean }) {
  const initial = value.kind === "initial" ? value.initial : (name.trim().slice(0, 1).toUpperCase() || "R");
  return (
    <div className={compact ? "flex flex-wrap items-center justify-between gap-3" : "flex flex-col gap-3"}>
      <div role="radiogroup" aria-label="Form" className="flex flex-wrap gap-1.5">
        {AVATAR_SHAPES.map((shape) => {
          const selected = value.kind === "shape" && value.shape === shape;
          return (
            <button
              key={shape}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={SHAPE_LABELS[shape]}
              title={SHAPE_LABELS[shape]}
              onClick={() => onChange({ kind: "shape", shape, color: value.color })}
              className={`rounded-lg p-0.5 ring-offset-1 ring-offset-surface ${selected ? "ring-2 ring-accent" : "hover:ring-1 hover:ring-line-strong"}`}
            >
              <BotAvatar avatar={{ kind: "shape", shape, color: value.color }} size={34} />
            </button>
          );
        })}
        <button
          type="button"
          role="radio"
          aria-checked={value.kind === "initial"}
          aria-label="Initial"
          title="Initial"
          onClick={() => onChange({ kind: "initial", initial, color: value.color })}
          className={`rounded-lg p-0.5 ring-offset-1 ring-offset-surface ${value.kind === "initial" ? "ring-2 ring-accent" : "hover:ring-1 hover:ring-line-strong"}`}
        >
          <BotAvatar avatar={{ kind: "initial", initial, color: value.color }} size={34} />
        </button>
      </div>
      {value.kind === "initial" && (
        <TextInput
          aria-label="Initial (1–2 tecken)"
          maxLength={2}
          value={value.initial}
          onChange={(e) => {
            const v = e.target.value.toUpperCase();
            onChange({ ...value, initial: v || initial });
          }}
          className={compact ? "w-12 px-1 text-center sm:w-14" : "w-20 text-center"}
        />
      )}
      <div role="radiogroup" aria-label="Färg" className="flex flex-wrap gap-2">
        {AVATAR_COLORS.map((color) => {
          const selected = value.color.toLowerCase() === color.toLowerCase();
          return (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`Färg ${color}`}
              onClick={() => onChange({ ...value, color })}
              className={`size-6 rounded-full ring-offset-2 ring-offset-surface ${selected ? "ring-2 ring-text" : ""}`}
              style={{ background: color }}
            />
          );
        })}
      </div>
    </div>
  );
}
