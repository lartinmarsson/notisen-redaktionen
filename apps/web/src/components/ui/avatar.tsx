import type { Avatar as AvatarData } from "@redaktionen/shared";
import { ProfessionFace } from "./profession-face";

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

/**
 * The figures: each shape is a soft body in the bot's colour with a face of its own, so a person's
 * bots tell apart at a glance. Polygons get their round corners from a thick stroke in the same colour.
 * `cx`/`cy` is the body's own centre: it turns around that point while the bot works, and the face
 * (or the initial) sits there and stays still.
 */
const FIGURES: Record<AvatarShape, { d: string; stroke: boolean; cx: number; cy: number }> = {
  circle: {
    d: "M12 1.6C17.9 1.4 22.6 6.1 22.4 12.3 22.3 18 17.6 22.5 11.7 22.4 6 22.3 1.5 17.6 1.6 11.8 1.7 6.2 6.3 1.8 12 1.6Z",
    stroke: false,
    cx: 12,
    cy: 12,
  },
  square: {
    d: "M7.2 1.8H16.8C20.1 1.8 22.2 3.9 22.2 7.2V16.8C22.2 20.1 20.1 22.2 16.8 22.2H7.2C3.9 22.2 1.8 20.1 1.8 16.8V7.2C1.8 3.9 3.9 1.8 7.2 1.8Z",
    stroke: false,
    cx: 12,
    cy: 12,
  },
  triangle: { d: "M12 2.6L21.18 18.5L2.82 18.5Z", stroke: true, cx: 12, cy: 13.2 },
  hexagon: { d: "M12 2L20.66 7L20.66 17L12 22L3.34 17L3.34 7Z", stroke: true, cx: 12, cy: 12 },
  star: {
    d: "M12 2L15.47 7.63L21.89 9.19L17.61 14.22L18.11 20.81L12 18.3L5.89 20.81L6.39 14.22L2.11 9.19L8.53 7.63Z",
    stroke: true,
    cx: 12,
    cy: 12.4,
  },
  diamond: { d: "M12 2.2L21.6 12L12 21.8L2.4 12Z", stroke: true, cx: 12, cy: 12 },
};

/** A face per shape, drawn around the body's centre in the colour that reads on the body. */
function Face({ shape, ink }: { shape: AvatarShape; ink: string }) {
  switch (shape) {
    case "circle":
      return (
        <g fill={ink}>
          <ellipse cx={9.2} cy={10.8} rx={1.45} ry={2.1} />
          <ellipse cx={14.8} cy={10.8} rx={1.45} ry={2.1} />
          <path d="M9.6 15.1q2.4 1.9 4.8 0" fill="none" stroke={ink} strokeWidth={1.6} strokeLinecap="round" />
        </g>
      );
    case "square":
      return (
        <g fill={ink}>
          <circle cx={8.7} cy={10.6} r={1.8} />
          <circle cx={15.3} cy={10.6} r={1.8} />
          <path d="M9.8 15.4h4.4" stroke={ink} strokeWidth={1.6} strokeLinecap="round" />
        </g>
      );
    case "triangle":
      return (
        <g fill={ink}>
          <circle cx={10.1} cy={13.4} r={1.55} />
          <circle cx={13.9} cy={13.4} r={1.55} />
        </g>
      );
    case "hexagon":
      return (
        <g fill="none" stroke={ink} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
          <path d="M7.8 11.6q1.4-1.8 2.8 0" />
          <path d="M13.4 11.6q1.4-1.8 2.8 0" />
          <path d="M10.4 14.6q1.6 1.3 3.2 0" />
        </g>
      );
    case "star":
      return (
        <g fill={ink}>
          <circle cx={10.2} cy={11.3} r={1.4} />
          <circle cx={13.8} cy={11.3} r={1.4} />
          <circle cx={12} cy={14.6} r={1} />
        </g>
      );
    case "diamond":
      return (
        <g fill={ink}>
          <circle cx={9.4} cy={11} r={1.6} />
          <path d="M13 11h3" stroke={ink} strokeWidth={1.7} strokeLinecap="round" />
          <path d="M10.2 14.6q1.8 1.4 3.6 0" fill="none" stroke={ink} strokeWidth={1.5} strokeLinecap="round" />
        </g>
      );
  }
}

function readableOn(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? "#1d1c1a" : "#ffffff";
}

/**
 * A bot's avatar: a figure in the bot's colour. A shape gets its own face; an initial sits on a soft
 * square body. While the bot works the body turns and the face or initial stays still, so the letter
 * on a bot like "R" is always readable. Circular avatars have a separate progress arc.
 */
export function BotAvatar({
  avatar,
  size = 32,
  className = "",
  label,
  working = false,
}: {
  avatar: AvatarData;
  size?: number;
  className?: string;
  label?: string;
  /** The bot is working right now: the body turns. */
  working?: boolean;
}) {
  const shape: AvatarShape = avatar.kind === "shape" ? avatar.shape : "square";
  const accessory = avatar.kind === "shape" ? avatar.accessory : undefined;
  const fig = FIGURES[shape];
  const ink = readableOn(avatar.color);
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`relative inline-flex shrink-0 items-center justify-center select-none ${className}`}
      style={{ width: size, height: size }}
      data-avatar-figure={shape}
      data-avatar-accessory={accessory}
      data-working={working ? "" : undefined}
    >
      {accessory ? (
        <ProfessionFace accessory={accessory} color={avatar.color} size={size} lightInk={ink === "#ffffff"} />
      ) : (
        <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className="overflow-visible">
          <g
            className={working && shape !== "circle" ? "figure-turn" : undefined}
            style={{ transformBox: "view-box", transformOrigin: `${fig.cx}px ${fig.cy}px` }}
          >
            <path
              d={fig.d}
              fill={avatar.color}
              stroke={fig.stroke ? avatar.color : undefined}
              strokeWidth={fig.stroke ? 3 : undefined}
              strokeLinejoin="round"
            />
          </g>
          {avatar.kind === "shape" && <Face shape={shape} ink={ink} />}
        </svg>
      )}
      {working && shape === "circle" && <span aria-hidden className="avatar-progress" />}
      {avatar.kind === "initial" && (
        <span
          className="absolute inset-0 flex items-center justify-center font-semibold"
          style={{
            color: ink,
            fontSize: Math.round(size * (avatar.initial.length > 1 ? 0.36 : 0.44)),
            letterSpacing: "-0.02em",
          }}
        >
          {avatar.initial}
        </span>
      )}
    </span>
  );
}
