import type { Avatar as AvatarData } from "@redaktionen/shared";

export const AVATAR_COLORS = [
  "#2F55D4",
  "#0F766E",
  "#B45309",
  "#BE123C",
  "#7C3AED",
  "#4D7C0F",
  "#475569",
  "#C2410C",
] as const;

/**
 * The colour for a person's next bot: the first in the palette none of their bots has, in palette
 * order (so bots get apart by order of creation, not by initial); when all are taken, the least used.
 */
export function nextBotColor(used: string[]): string {
  const norm = used.map((c) => c.toLowerCase());
  const free = AVATAR_COLORS.find((c) => !norm.includes(c.toLowerCase()));
  if (free) return free;
  const count = (c: string) => norm.filter((u) => u === c.toLowerCase()).length;
  return [...AVATAR_COLORS].sort((a, b) => count(a) - count(b))[0]!;
}

export const AVATAR_SHAPES = ["circle", "square", "triangle", "hexagon", "star", "diamond"] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

export const SHAPE_LABELS: Record<AvatarShape, string> = {
  circle: "Cirkel",
  square: "Kvadrat",
  triangle: "Triangel",
  hexagon: "Sexhörning",
  star: "Stjärna",
  diamond: "Romb",
};

const SHAPE_PATHS: Record<AvatarShape, string> = {
  circle: "M12 5.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Z",
  square: "M6.5 6.5h11v11h-11z",
  triangle: "M12 5.5 18.5 17.5h-13z",
  hexagon: "M12 5l6 3.5v7L12 19l-6-3.5v-7z",
  star: "m12 4.8 2.1 4.5 4.9.6-3.6 3.4.9 4.9L12 15.8l-4.3 2.4.9-4.9L5 9.9l4.9-.6z",
  diamond: "M12 4.5 19 12l-7 7.5L5 12z",
};

function readableOn(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? "#1d1c1a" : "#ffffff";
}

/** A bot's avatar: a tinted tile with a shape, or with one or two initials. */
export function BotAvatar({
  avatar,
  size = 32,
  className = "",
  label,
}: {
  avatar: AvatarData;
  size?: number;
  className?: string;
  label?: string;
}) {
  const radius = Math.round(size * 0.28);
  if (avatar.kind === "initial") {
    return (
      <span
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        className={`inline-flex shrink-0 items-center justify-center font-semibold select-none ${className}`}
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          background: avatar.color,
          color: readableOn(avatar.color),
          fontSize: Math.round(size * (avatar.initial.length > 1 ? 0.36 : 0.44)),
          letterSpacing: "-0.02em",
        }}
      >
        {avatar.initial}
      </span>
    );
  }
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`inline-flex shrink-0 items-center justify-center ${className}`}
      style={{ width: size, height: size, borderRadius: radius, background: `${avatar.color}1f` }}
    >
      <svg viewBox="0 0 24 24" width={size * 0.78} height={size * 0.78} aria-hidden>
        <path d={SHAPE_PATHS[avatar.shape]} fill={avatar.color} strokeLinejoin="round" />
      </svg>
    </span>
  );
}
