"use client";

import { Menu } from "lucide-react";
import { IconButton } from "../ui/button";
import { useShell } from "./shell-context";

/** Opens the sidebar drawer on small screens. */
export function MenuButton() {
  const { setSidebarOpen } = useShell();
  return (
    <IconButton label="Öppna menyn" className="md:hidden" onClick={() => setSidebarOpen(true)} data-testid="open-sidebar">
      <Menu className="size-5" aria-hidden />
    </IconButton>
  );
}

export function MobileTopBar({ title }: { title: string }) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 md:hidden">
      <MenuButton />
      <span className="text-[15px] font-semibold">{title}</span>
    </div>
  );
}
