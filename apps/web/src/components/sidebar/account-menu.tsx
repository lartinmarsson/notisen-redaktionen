"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDown, FolderOpen, LogOut, Settings } from "lucide-react";
import { useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { api } from "@/lib/api";
import { disablePush } from "@/lib/push";
import { markSigningOut } from "@/lib/return-to";
import { useShell } from "../shell/shell-context";
import { useToast } from "../ui/toast";

const ITEM =
  "flex h-8 cursor-default items-center gap-2 rounded-md px-2.5 outline-none select-none data-[highlighted]:bg-surface-2";

export function AccountMenu() {
  const { me, openSettings } = useShell();
  const qc = useQueryClient();
  const router = useRouter();
  const toast = useToast();

  const logout = async () => {
    markSigningOut(true);
    try {
      // N-01: a signed-out device gets no more pushes (bounded: signing out never waits long on it).
      await Promise.race([disablePush(), new Promise((r) => setTimeout(r, 2000))]);
      await api.logout();
      qc.clear();
      router.replace("/logga-in");
    } catch (err) {
      markSigningOut(false);
      toast.error(err);
    }
  };

  return (
    <div className="border-t border-line p-2 lg:px-3">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-2 data-[state=open]:bg-surface-2"
          aria-label={`Konto: ${me.name}`}
          data-testid="account-menu"
        >
          <span className="inline-flex size-8 items-center justify-center rounded-full bg-surface-3 text-[13px] font-semibold">
            {me.name.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14.5px] font-medium">{me.name}</span>
            <span className="block truncate text-[12.5px] text-text-3">
              {me.role === "admin" ? "Admin" : "Medlem"}
            </span>
          </span>
          <ChevronsUpDown className="size-3.5 text-text-3" aria-hidden />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side="top"
            align="start"
            sideOffset={6}
            className="z-50 w-[var(--radix-dropdown-menu-trigger-width)] min-w-[220px] rounded-lg border border-line bg-surface p-1 text-[13.5px] shadow-pop"
          >
            <div className="px-2.5 py-1.5 text-xs text-text-3">{me.email}</div>
            <DropdownMenu.Item className={ITEM} onSelect={() => router.push("/arbetsyta")} data-testid="menu-workspace">
              <FolderOpen className="size-3.5" aria-hidden />
              Arbetsyta
            </DropdownMenu.Item>
            <DropdownMenu.Item className={ITEM} onSelect={() => openSettings("general")}>
              <Settings className="size-3.5" aria-hidden />
              Inställningar
            </DropdownMenu.Item>
            <DropdownMenu.Item className={ITEM} onSelect={() => void logout()}>
              <LogOut className="size-3.5" aria-hidden />
              Logga ut
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
