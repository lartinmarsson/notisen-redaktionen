import type { ConnectorIcon as Icon } from "@redaktionen/shared";
import { presetForHost } from "@/lib/preset-match";
import { BotAvatar } from "../ui/avatar";
import { BRAND_ICONS, type BrandIcon } from "./brand-icons";

/** The logo for a preset's key (`brand`) or for a server's host; undefined → the letter tile. */
export function brandIconFor(host?: string | null, brand?: string): BrandIcon | undefined {
  const key = brand ?? presetForHost(host)?.key;
  return key && Object.hasOwn(BRAND_ICONS, key) ? BRAND_ICONS[key] : undefined;
}

/**
 * A connector's icon. A ready-made app with a logo (by `brand`, the preset's key, or by the
 * server's `host`) gets the logo on a white tile; every other app the same tile as a bot's
 * initial avatar, so the two read as one family. Same size and rounding either way.
 */
export function ConnectorIcon({
  icon,
  host,
  brand,
  size = 32,
  className = "",
}: {
  icon: Icon;
  host?: string | null;
  brand?: string;
  size?: number;
  className?: string;
}) {
  const logo = brandIconFor(host, brand);
  if (!logo) {
    return <BotAvatar avatar={{ kind: "initial", initial: icon.initial, color: icon.color }} size={size} className={className} />;
  }
  return (
    <span
      aria-hidden
      data-brand-icon
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden border border-line bg-white ${className}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.28) }}
    >
      {logo.kind === "file" ? (
        <img src={logo.src} alt="" width={size} height={size} className="size-full" draggable={false} />
      ) : (
        <svg viewBox="0 0 24 24" width={Math.round(size * 0.58)} height={Math.round(size * 0.58)} aria-hidden>
          {logo.paths.map((p) => (
            <path key={p.color + p.d.slice(0, 12)} d={p.d} fill={p.color} />
          ))}
        </svg>
      )}
    </span>
  );
}
