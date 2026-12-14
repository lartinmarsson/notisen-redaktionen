"use client";

import { MoreHorizontal } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { Button } from "./button";
import { Dialog } from "./dialog";

export type RowMenuItem = {
  key: string;
  label: string;
  onSelect: () => void;
  /** Destructive (delete): asks once before `onSelect` runs. */
  confirm?: { title: string; text: string; action: string };
  separatorBefore?: boolean;
};

const CONTENT = "z-50 min-w-[190px] rounded-[14px] border border-line bg-surface p-1.5 text-[13.5px] shadow-pop focus:outline-none";
const ITEM = "flex h-9 cursor-default items-center rounded-lg px-2.5 outline-none select-none data-[highlighted]:bg-surface-2";

/**
 * The "…" of a list row: everything but the quick actions. Visible on hover and focus with a
 * pointer; always on touch screens. Deleting asks once, in a dialog.
 */
export function RowMenu({ label, items, alwaysVisible = false }: { label: string; items: RowMenuItem[]; alwaysVisible?: boolean }) {
  const [confirm, setConfirm] = useState<RowMenuItem | null>(null);
  const [busy, setBusy] = useState(false);
  if (items.length === 0) return null;
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          aria-label={label}
          className={`inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text data-[state=open]:bg-surface-2 data-[state=open]:opacity-100 ${
            alwaysVisible ? "" : "pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100 pointer-fine:focus-visible:opacity-100"
          }`}
          data-testid="row-menu"
          onClick={(e) => e.stopPropagation()}
        >
          <MoreHorizontal className="size-4" aria-hidden />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className={CONTENT} align="end" sideOffset={4} onClick={(e) => e.stopPropagation()}>
            {items.map((it) => (
              <div key={it.key}>
                {it.separatorBefore && <DropdownMenu.Separator className="my-1 h-px bg-line" />}
                <DropdownMenu.Item
                  className={ITEM}
                  onSelect={() => (it.confirm ? setConfirm(it) : it.onSelect())}
                  data-testid={`row-menu-${it.key}`}
                >
                  {it.label}
                </DropdownMenu.Item>
              </div>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {confirm?.confirm && (
        <Dialog open onOpenChange={(o) => !o && setConfirm(null)} title={confirm.confirm.title}>
          <div className="flex flex-col gap-4" data-testid="confirm-dialog">
            <p className="text-[14px] text-text-2">{confirm.confirm.text}</p>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setConfirm(null)}>Avbryt</Button>
              <Button
                variant="danger"
                disabled={busy}
                data-testid="confirm-action"
                onClick={() => {
                  setBusy(true);
                  try {
                    confirm.onSelect();
                  } finally {
                    setBusy(false);
                    setConfirm(null);
                  }
                }}
              >
                {confirm.confirm.action}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
