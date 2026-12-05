"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useBots } from "@/lib/queries";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { MobileTopBar } from "./mobile-top-bar";
import { useShell } from "./shell-context";

/** "/" opens the primary bot (or the first visible one). */
export function HomeRedirect() {
  const router = useRouter();
  const shell = useShell();
  const { data: bots, isPending } = useBots();
  const target = bots?.find((b) => b.isPrimary && !b.archived) ?? bots?.find((b) => !b.archived && !b.hidden);

  useEffect(() => {
    if (target) router.replace(`/bot/${target.id}`);
  }, [target, router]);

  if (isPending || target) {
    return (
      <div className="flex flex-1 items-center justify-center text-text-3">
        <Spinner className="size-5" label="Laddar" />
      </div>
    );
  }
  return (
    <>
      <MobileTopBar title="Redaktionen" />
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[15px] font-medium">Du har inga aktiva bots.</p>
        <Button variant="primary" onClick={shell.openCreateBot}>
          <Plus className="size-4" aria-hidden />
          Ny bot
        </Button>
      </div>
    </>
  );
}
