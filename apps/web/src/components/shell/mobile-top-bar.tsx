"use client";

import { Menu } from "lucide-react";
import { useInbox } from "@/lib/queries";
import { IconButton } from "../ui/button";
import { StringerMark } from "../ui/stringer-mark";
import { useShell } from "./shell-context";

/** Opens the sidebar drawer on small screens; shows how many things wait for you (the count is otherwise only in the drawer). */
export function MenuButton() {
  const { setSidebarOpen } = useShell();
  const pending = useInbox().data?.count ?? 0;
  return (
    <IconButton
      label={pending > 0 ? `Öppna menyn – ${pending} väntar på dig` : "Öppna menyn"}
      className="relative md:hidden"
      onClick={() => setSidebarOpen(true)}
      data-testid="open-sidebar"
    >
      <Menu className="size-5" aria-hidden />
      {pending > 0 && (
        <span
          aria-hidden
          data-testid="menu-pending-count"
          className="tabular absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-attention px-1 text-center text-[10px] leading-4 font-semibold text-white dark:text-[#1c1405]"
        >
          {pending > 99 ? "99+" : pending}
        </span>
      )}
    </IconButton>
  );
}

export function MobileTopBar({ title }: { title: string }) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 md:hidden">
      <MenuButton />
      <span className="flex items-center gap-2 text-[15px] font-semibold">
        {title === "Stringer" && <StringerMark size={22} />}
        {title}
      </span>
    </div>
  );
}
