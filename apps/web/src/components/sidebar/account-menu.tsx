"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDown, FolderOpen, FolderPlus, Gauge, History, LogOut, Plug, Settings } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { api } from "@/lib/api";
import { disablePush } from "@/lib/push";
import { useConnectors } from "@/lib/queries";
import { markSigningOut } from "@/lib/return-to";
import { useShell } from "../shell/shell-context";
import { IconButton } from "../ui/button";
import { useToast } from "../ui/toast";

const ITEM =
  "flex h-8 cursor-default items-center gap-2 rounded-md px-2.5 outline-none select-none data-[highlighted]:bg-surface-2";

export function AccountMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { me, openSettings, openSectionDialog, openReleases } = useShell();
  const qc = useQueryClient();
  const router = useRouter();
  const toast = useToast();
  const connectors = useConnectors();
  const needsSignIn = (connectors.data ?? []).filter((c) => c.status === "needs_auth").length;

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
    <div className="flex shrink-0 items-center gap-1 border-t border-line px-2 py-1.5 md:py-2 lg:px-3">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 data-[state=open]:bg-surface-2 max-md:mr-auto max-md:min-h-11 max-md:select-none max-md:[-webkit-touch-callout:none] md:flex-1 md:gap-3 md:py-2"
          aria-label={`Konto: ${me.name}`}
          data-testid="account-menu"
        >
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[13px] font-semibold">
            {me.name.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1 max-md:leading-4">
            <span className="block truncate text-[14.5px] font-medium">{me.name}</span>
            <span className="block truncate text-[12.5px] text-text-3">
              {me.role === "admin" ? "Admin" : "Medlem"}
            </span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-text-3" aria-hidden />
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
            {me.role === "admin" && (
              <DropdownMenu.Item className={ITEM} onSelect={() => openSettings("usage")} data-testid="menu-usage">
                <Gauge className="size-3.5" aria-hidden />
                Usage
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item className={ITEM} onSelect={openReleases} data-testid="menu-releases">
              <History className="size-3.5" aria-hidden />
              Nytt i Stringer
            </DropdownMenu.Item>
            <DropdownMenu.Item className={ITEM} onSelect={() => void logout()}>
              <LogOut className="size-3.5" aria-hidden />
              Logga ut
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {/* Keep the drawer open so the new heading is visible when the dialog closes. */}
      <IconButton
        label="Ny sektion"
        aria-haspopup="dialog"
        onClick={() => openSectionDialog({ create: true })}
        className="size-11 touch-manipulation md:hidden"
        data-testid="sidebar-new-section"
      >
        <FolderPlus className="size-5" aria-hidden />
      </IconButton>
      {/* Appar (kopplingar) one click away; the dot says an account needs a new sign-in. */}
      <Link
        href="/kopplingar"
        onClick={onNavigate}
        className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text md:size-10"
        aria-label={needsSignIn > 0 ? "Appar – ett konto behöver loggas in igen" : "Appar"}
        title="Appar"
        data-testid="sidebar-apps"
      >
        <Plug className="size-[18px]" aria-hidden />
        {needsSignIn > 0 && (
          <span className="absolute top-2 right-2 size-2 rounded-full bg-attention ring-2 ring-surface" data-testid="sidebar-apps-dot" aria-hidden />
        )}
      </Link>
    </div>
  );
}
