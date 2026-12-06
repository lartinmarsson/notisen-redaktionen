"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useBots } from "@/lib/queries";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { MobileTopBar } from "./mobile-top-bar";
import { useShell } from "./shell-context";

/**
 * "/" opens the primary bot (or the first visible one). It is also where the hub sends the
 * browser back after an app sign-in (`?connector=…&connection=…`, CONNECTOR_RETURN_URL
 * defaults to the app's root): that goes on to Koppla appar, which shows the result.
 */
export function HomeRedirect() {
  const router = useRouter();
  const shell = useShell();
  const { data: bots, isPending } = useBots();
  const target = bots?.find((b) => b.isPrimary && !b.archived) ?? bots?.find((b) => !b.archived && !b.hidden);
  const [connectReturn] = useState(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).has("connection")
      ? window.location.search
      : null,
  );

  useEffect(() => {
    if (connectReturn) router.replace(`/kopplingar${connectReturn}`);
    else if (target) router.replace(`/bot/${target.id}`);
  }, [target, router, connectReturn]);

  if (isPending || target || connectReturn) {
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
