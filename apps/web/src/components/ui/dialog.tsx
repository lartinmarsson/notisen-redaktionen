"use client";

import { Dialog as RDialog } from "radix-ui";
import { X } from "lucide-react";
import { useUpdateGuard } from "@/lib/update-guard";
import { useSidebarSwipe } from "./use-sidebar-swipe";

/** Centered modal dialog (Radix: focus trap, Esc, aria wiring). */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  initialFocus,
  children,
  width = "max-w-md",
  blockUpdate = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  initialFocus?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
  width?: string;
  /** Read-only release notes can offer the same update action as the notification. */
  blockUpdate?: boolean;
}) {
  useUpdateGuard(open && blockUpdate ? "dialog" : null);
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-[rgb(40_30_20/0.28)] backdrop-blur-[2px] dark:bg-black/60" />
        <RDialog.Content
          onOpenAutoFocus={(event) => {
            if (!initialFocus?.current) return;
            event.preventDefault();
            initialFocus.current.focus({ preventScroll: true });
          }}
          className={`fixed top-1/2 left-1/2 z-50 flex max-h-[min(90dvh,760px)] w-[calc(100vw-24px)] ${width} -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop focus:outline-none`}
          aria-describedby={description ? undefined : undefined}
        >
          <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-3">
            <div>
              <RDialog.Title className="text-[17px] font-semibold tracking-[-0.01em]">{title}</RDialog.Title>
              {description ? (
                <RDialog.Description className="mt-0.5 text-[13.5px] text-text-2">{description}</RDialog.Description>
              ) : (
                <RDialog.Description className="sr-only">{title}</RDialog.Description>
              )}
            </div>
            <RDialog.Close
              aria-label="Stäng"
              className="-mt-0.5 -mr-2 inline-flex size-8 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text"
            >
              <X className="size-4" aria-hidden />
            </RDialog.Close>
          </div>
          <div className="scroll-thin overflow-y-auto px-6 pt-2 pb-5">{children}</div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/** Side sheet used for the sidebar and details panel on small screens. */
export function Sheet({
  open,
  onOpenChange,
  side,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side: "left" | "right";
  title: string;
  children: React.ReactNode;
}) {
  useUpdateGuard(open ? "dialog" : null);
  const swipe = useSidebarSwipe(open && side === "left", () => onOpenChange(false));
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay
          ref={swipe.overlay}
          className={`fixed inset-0 z-40 bg-[rgb(40_30_20/0.28)] dark:bg-black/60 ${side === "left" ? "sidebar-shade" : ""}`}
        />
        <RDialog.Content
          {...(side === "left" ? swipe.handlers : {})}
          className={`fixed inset-y-0 z-40 flex flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-pop focus:outline-none ${
            side === "left"
              ? "sidebar-sheet left-0 w-[min(88vw,320px)] border-r border-line pl-[env(safe-area-inset-left)]"
              : "right-0 w-[min(100vw,440px)] border-l border-line pr-[env(safe-area-inset-right)]"
          }`}
        >
          <RDialog.Title className="sr-only">{title}</RDialog.Title>
          <RDialog.Description className="sr-only">{title}</RDialog.Description>
          {children}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
