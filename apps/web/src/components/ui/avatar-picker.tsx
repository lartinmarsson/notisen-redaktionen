"use client";

import { ACCESSORY_COLORS, AvatarAccessorySchema, type Avatar } from "@redaktionen/shared";
import { useId } from "react";
import { AVATAR_COLORS, AVATAR_SHAPES, BotAvatar, SHAPE_LABELS } from "./avatar";
import { TextInput } from "./field";
import { ACCESSORY_NAMES, professionAvatar } from "./profession-face";

const pastels = [...Object.values(ACCESSORY_COLORS), "#F0C3A6"];

export function AvatarPicker({ value, onChange, name, compact }: {
  value: Avatar; onChange: (a: Avatar) => void; name: string; compact?: boolean;
}) {
  const group = useId();
  const initial = value.kind === "initial" ? value.initial : (name.trim().slice(0, 1).toUpperCase() || "R");
  const accessory = value.kind === "shape" ? value.accessory : undefined;
  const colors: string[] = accessory ? [...pastels] : [...AVATAR_COLORS];
  const matches = (color: string) => value.color.toLowerCase() === color.toLowerCase();
  if (!colors.some(matches)) colors.push(value.color);

  const choice = (title: string, preview: Avatar, selected: boolean) => (
    <label key={title} title={title} className="group relative min-w-0 cursor-pointer">
      <input type="radio" name={group} aria-label={title} checked={selected} onChange={() => onChange(preview)}
        className="peer absolute inset-0 size-full cursor-pointer opacity-0" />
      <span className="flex h-10 items-center justify-center rounded-lg border border-transparent group-hover:bg-surface-2 peer-checked:border-accent peer-checked:bg-accent/10 peer-focus-visible:ring-2 peer-focus-visible:ring-accent">
        <BotAvatar avatar={preview} size={34} className="pointer-events-none max-w-full" />
      </span>
    </label>
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div role="radiogroup" aria-label="Form" className={compact ? "grid gap-2 sm:grid-cols-2 sm:gap-6" : "grid gap-2"}>
        <div className="min-w-0">
          <div className="mb-1 text-[13px] font-medium">Yrkesdetaljer</div>
          <div className="grid grid-cols-7 gap-0.5">
            {AvatarAccessorySchema.options.map((id) =>
              choice(ACCESSORY_NAMES[id], accessory === id ? value : professionAvatar(id), accessory === id)
            )}
          </div>
        </div>
        <div className="min-w-0">
          <div className="mb-1 text-[13px] font-medium">Former och initialer</div>
          <div className="grid grid-cols-7 gap-0.5">
            {AVATAR_SHAPES.map((shape) => choice(SHAPE_LABELS[shape], { kind: "shape", shape, color: value.color },
              value.kind === "shape" && value.shape === shape && !accessory))}
            {choice("Initial", { kind: "initial", initial, color: value.color }, value.kind === "initial")}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div role="radiogroup" aria-label="Färg" className="flex flex-1 items-center sm:gap-1">
          {colors.map((color) => (
            <label key={color} className="relative flex h-9 min-w-6 flex-1 cursor-pointer items-center justify-center sm:max-w-8">
              <input type="radio" name={group + "-color"} aria-label={`Färg ${color}`} checked={matches(color)}
                onChange={() => onChange({ ...value, color })} className="peer absolute inset-0 size-full cursor-pointer opacity-0" />
              <span className="pointer-events-none size-5 rounded-full ring-offset-2 ring-offset-surface peer-checked:ring-2 peer-checked:ring-text peer-focus-visible:ring-2 peer-focus-visible:ring-accent"
                style={{ background: color }} />
            </label>
          ))}
        </div>
        {value.kind === "initial" && (
          <TextInput aria-label="Initial (1–2 tecken)" maxLength={2} value={value.initial} className="max-w-12 px-1 text-center"
            onChange={(e) => onChange({ ...value, initial: e.target.value.toUpperCase() || initial })} />
        )}
      </div>
    </div>
  );
}
