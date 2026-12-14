"use client";

import { X } from "lucide-react";
import { Dialog as RDialog } from "radix-ui";
import { IconButton } from "./button";

/** A sheet from the right (full width on a phone): details on demand, the view behind stays. */
export function SideSheet({
  open,
  onOpenChange,
  title,
  subtitle,
  icon,
  testId,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle: string;
  icon?: React.ReactNode;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-40 bg-[rgb(40_30_20/0.22)] dark:bg-black/55" />
        <RDialog.Content
          className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-line bg-surface shadow-pop focus:outline-none sm:w-[min(100vw,560px)]"
          data-testid={testId}
        >
          <div className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-5">
            {icon && <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2">{icon}</span>}
            <div className="min-w-0 flex-1">
              <RDialog.Title className="truncate text-[15px] font-semibold">{title}</RDialog.Title>
              <RDialog.Description className="truncate text-[12.5px] text-text-3">{subtitle}</RDialog.Description>
            </div>
            <RDialog.Close asChild>
              <IconButton label="Stäng" data-testid={testId ? `${testId}-close` : undefined}>
                <X className="size-4" aria-hidden />
              </IconButton>
            </RDialog.Close>
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
