"use client";

import type { NotificationSettings } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Zap } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatAhead } from "@/lib/format";
import { setNotificationSettings, upsertBrief } from "@/lib/proactive-queries";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { TimeInput } from "../ui/time-input";
import { useToast } from "../ui/toast";

/** The morning brief: on/off, the time (on working days) and a run now. */
export function BriefDetail({ settings }: { settings: NotificationSettings }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<void>) => {
    setBusy(true);
    fn()
      .catch((err: unknown) => toast.error(err))
      .finally(() => setBusy(false));
  };
  const b = settings.brief;
  return (
    <div className="flex flex-col gap-3" data-testid="brief-detail">
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <Switch
          id="brief-detail-enabled"
          label="Morgonbrief"
          checked={b.enabled}
          disabled={busy}
          onCheckedChange={(v) =>
            run(async () => setNotificationSettings(qc, (await api.updateNotificationSettings({ brief: { enabled: v } })).settings))
          }
        />
        <label htmlFor="brief-detail-time">Klockan</label>
        <TimeInput
          id="brief-detail-time"
          value={b.time}
          disabled={busy || !b.enabled}
          onCommit={(t) => {
            if (t !== b.time) run(async () => setNotificationSettings(qc, (await api.updateNotificationSettings({ brief: { time: t } })).settings));
          }}
        />
      </div>
      <p className="text-[12.5px] text-text-3">
        {b.enabled && b.nextBriefAt ? `Nästa: ${formatAhead(b.nextBriefAt)}` : "Avstängd."} Huvudboten skriver den i sin tråd.
      </p>
      <Button
        variant="primary"
        className="self-start"
        disabled={busy}
        onClick={() =>
          run(async () => {
            const res = await api.runBrief();
            upsertBrief(qc, res.brief);
            toast.info(res.brief.status === "writing" ? "Morgonbriefen skrivs nu." : "Morgonbriefen är klar.");
          })
        }
      >
        <Zap className="size-4" aria-hidden />
        Kör nu
      </Button>
    </div>
  );
}
