import { CalendarSync, FileText, Globe, Info, KeyRound, Mail, ScanSearch, StickyNote, Sunrise, Webhook } from "lucide-react";
import { Popover } from "radix-ui";

/**
 * Status everywhere: a dot and a word in three fixed tones — active, needs attention, paused/off.
 */
export type StatusTone = "active" | "attention" | "off";

const DOT: Record<StatusTone, string> = {
  active: "bg-ok",
  attention: "bg-attention",
  off: "bg-text-3/60",
};

const WORD: Record<StatusTone, string> = {
  active: "text-text-2",
  attention: "text-attention font-medium",
  off: "text-text-3",
};

export function StatusDot({ tone, label, className = "" }: { tone: StatusTone; label: string; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-[12.5px] whitespace-nowrap ${WORD[tone]} ${className}`} data-testid="status" data-tone={tone}>
      <span className={`size-1.5 shrink-0 rounded-full ${DOT[tone]}`} aria-hidden />
      {label}
    </span>
  );
}

/** The fixed icon per type of thing that runs or is stored. */
export type ThingType = "routine" | "webhook" | "board" | "mail" | "file" | "scan" | "brief" | "browser" | "login";

const ICONS: Record<ThingType, typeof Globe> = {
  routine: CalendarSync,
  webhook: Webhook,
  board: StickyNote,
  mail: Mail,
  file: FileText,
  scan: ScanSearch,
  brief: Sunrise,
  browser: Globe,
  login: KeyRound,
};

export const TYPE_LABELS: Record<ThingType, string> = {
  routine: "Rutin",
  webhook: "Webhook",
  board: "Tavelbevakning",
  mail: "Nytt mejl",
  file: "Ny fil",
  scan: "Genomsökning",
  brief: "Morgonbrief",
  browser: "Webbplats",
  login: "Inloggning",
};

export function TypeIcon({ type, className = "size-4" }: { type: ThingType; className?: string }) {
  const Icon = ICONS[type];
  return <Icon className={`shrink-0 text-text-2 ${className}`} aria-label={TYPE_LABELS[type]} role="img" />;
}

/** An explanation behind an info mark: one sentence in the view, the rest here. */
export function InfoMark({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={label}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-text-3 hover:bg-surface-2 hover:text-text"
        data-testid="info-mark"
      >
        <Info className="size-3.5" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-w-[300px] rounded-lg border border-line bg-surface px-3 py-2.5 text-[12.5px] leading-relaxed text-text-2 shadow-pop focus:outline-none"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
