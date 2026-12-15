"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Automation } from "@/lib/automations";
import { POLL_ERROR_LABELS, PROACTIVE_SKIP_LABELS, SKIP_REASON_LABELS } from "@/lib/labels";
import type { ConnectorTriggerPollResponse } from "@redaktionen/shared";
import {
  addConnectorTriggerPoll,
  removeBoardTrigger,
  removeConnectorTrigger,
  removeRoutine,
  removeWebhook,
  setNotificationSettings,
  setScan,
  upsertBoardTrigger,
  upsertBrief,
  upsertConnectorTrigger,
  upsertRoutine,
  upsertRoutineRun,
  upsertWebhook,
  upsertWebhookEvent,
} from "@/lib/proactive-queries";
import { qk, refresh } from "@/lib/queries";
import type { RowMenuItem } from "../ui/row-menu";
import { useToast } from "../ui/toast";

/** "Kolla nu": what the poll found, in one line. */
function pollToast({ poll, trigger }: ConnectorTriggerPollResponse, word: string): string {
  switch (poll.outcome) {
    case "baseline":
      return `Bevakar nu. ${poll.seen} ${word} som redan fanns startar inget.`;
    case "ok":
      return poll.fired > 0
        ? `${poll.fired} ${poll.fired === 1 ? (word === "mejl" ? "nytt mejl" : "ny fil") : `nya ${word}`} – boten börjar arbeta.`
        : `Inget nytt som matchar (${poll.seen} ${word} kollade).`;
    case "needs_auth":
      return `Du behöver logga in i ${trigger.connectorName} igen.`;
    case "refused":
    case "failed":
      return `Kontrollen gick inte: ${(trigger.lastError ?? trigger.pauseNote ?? (poll.errorCode ? (POLL_ERROR_LABELS[poll.errorCode] ?? "okänt fel") : "okänt fel")).replace(/\.$/, "")}.`;
  }
}

export type AutomationActions = {
  busy: boolean;
  /** Relay manages the subscription. Stringer can only pause local notifications. */
  relayInbox: boolean;
  /** Kör nu (routines, scans, the brief; a webhook's test event). */
  runNow: (() => void) | null;
  runLabel: string;
  /** Pausa / Återuppta. */
  toggle: () => void;
  toggleLabel: string;
  /** The "…" menu besides the quick actions (open, edit, group, delete …). */
  menu: (open: () => void, edit: (() => void) | null) => RowMenuItem[];
  /** Egen grupp: the dialog's state and the save (null for the scan and the brief). */
  groupOpen: boolean;
  setGroupOpen: (o: boolean) => void;
  saveGroup: ((group: string | null) => Promise<void>) | null;
};

/** What can be done with an automation from its row or its detail view: one place for all kinds. */
export function useAutomationActions(a: Automation, botName: string): AutomationActions {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const act = (fn: () => Promise<void>) => {
    setBusy(true);
    fn()
      .catch((err: unknown) => toast.error(err))
      .finally(() => setBusy(false));
  };
  const paused = a.status === "paused";
  const s = a.source;
  const relayInbox = s.kind === "webhook" && s.webhook.relayInbox === true;

  let runNow: (() => void) | null = null;
  let runLabel = "Kör nu";
  let toggle: () => void;
  let del: (() => Promise<void>) | null = null;
  let delText = "";
  let saveGroup: ((group: string | null) => Promise<void>) | null = null;

  switch (s.kind) {
    case "routine":
      runNow = () =>
        act(async () => {
          const res = await api.runRoutine(s.routine.id);
          upsertRoutineRun(qc, res.run);
          if (res.run.status === "skipped" && res.run.skipReason) toast.info(`Körningen hoppades över: ${SKIP_REASON_LABELS[res.run.skipReason]}.`);
          else toast.info(`”${s.routine.name}” körs nu.`);
        });
      toggle = () =>
        act(async () => {
          const res = paused ? await api.resumeRoutine(s.routine.id) : await api.pauseRoutine(s.routine.id);
          upsertRoutine(qc, res.routine);
        });
      del = async () => {
        await api.deleteRoutine(s.routine.id);
        removeRoutine(qc, s.routine.botId, s.routine.id);
      };
      saveGroup = async (group) => upsertRoutine(qc, (await api.updateRoutine(s.routine.id, { group })).routine);
      delText = `Rutinen ”${s.routine.name}” och dess historik försvinner.`;
      break;
    case "webhook":
      toggle = () =>
        act(async () => {
          const res = paused ? await api.resumeWebhook(s.webhook.id) : await api.pauseWebhook(s.webhook.id);
          upsertWebhook(qc, res.webhook);
        });
      if (relayInbox) break;
      runLabel = "Skicka testevent";
      runNow = paused
        ? null
        : () =>
            act(async () => {
              const res = await api.testWebhook(s.webhook.id);
              upsertWebhookEvent(qc, res.event);
              toast.info("Ett testevent skickades.");
            });
      del = async () => {
        await api.deleteWebhook(s.webhook.id);
        removeWebhook(qc, s.webhook.botId, s.webhook.id);
      };
      saveGroup = async (group) => upsertWebhook(qc, (await api.updateWebhook(s.webhook.id, { group })).webhook);
      delText = `Webhooken ”${s.webhook.name}” tas bort och adressen slutar fungera.`;
      break;
    case "board":
      toggle = () =>
        act(async () => {
          const res = paused ? await api.resumeBoardTrigger(s.trigger.id) : await api.pauseBoardTrigger(s.trigger.id);
          upsertBoardTrigger(qc, res.trigger);
        });
      del = async () => {
        await api.deleteBoardTrigger(s.trigger.id);
        removeBoardTrigger(qc, s.trigger.botId, s.trigger.id);
      };
      saveGroup = async (group) => upsertBoardTrigger(qc, (await api.updateBoardTrigger(s.trigger.id, { group })).trigger);
      delText = `Tavelbevakningen ”${s.trigger.name}” tas bort.`;
      break;
    case "connector": {
      const t = s.trigger;
      const word = t.kind === "mail" ? "mejl" : "filer";
      // The hub answers 409 while the trigger or the bot is paused: no button then.
      runNow = paused
        ? null
        : () =>
            act(async () => {
              const res = await api.pollConnectorTrigger(t.id);
              upsertConnectorTrigger(qc, res.trigger);
              addConnectorTriggerPoll(qc, res.poll);
              toast.info(pollToast(res, word));
            });
      toggle = () =>
        act(async () => {
          const res = paused ? await api.resumeConnectorTrigger(t.id) : await api.pauseConnectorTrigger(t.id);
          upsertConnectorTrigger(qc, res.trigger);
        });
      del = async () => {
        await api.deleteConnectorTrigger(t.id);
        removeConnectorTrigger(qc, t.botId, t.id);
      };
      saveGroup = async (group) => upsertConnectorTrigger(qc, (await api.updateConnectorTrigger(t.id, { group })).trigger);
      delText = `Bevakningen ”${t.name}” tas bort. Körningar som väntar avbryts.`;
      break;
    }
    case "scan":
      runNow = () =>
        act(async () => {
          const res = await api.runScan(s.scan.botId);
          if (res.skipped) toast.info(`Genomsökningen startade inte. ${PROACTIVE_SKIP_LABELS[res.skipped]}`);
          else toast.info(`${botName} söker igenom sitt område.`);
          void refresh(qc, { queryKey: qk.scans(s.scan.botId) });
        });
      toggle = () =>
        act(async () => {
          const res = await api.updateScan(s.scan.botId, { enabled: paused });
          setScan(qc, res.scan);
        });
      break;
    case "brief":
      runNow = () =>
        act(async () => {
          const res = await api.runBrief();
          upsertBrief(qc, res.brief);
          toast.info(res.brief.status === "writing" ? "Morgonbriefen skrivs nu." : "Morgonbriefen är klar.");
        });
      toggle = () =>
        act(async () => {
          const res = await api.updateNotificationSettings({ brief: { enabled: paused } });
          setNotificationSettings(qc, res.settings);
        });
      break;
  }

  const onOff = s.kind === "scan" || s.kind === "brief";
  const toggleLabel = onOff ? (paused ? "Slå på" : "Stäng av") : paused ? "Återuppta" : "Pausa";
  const kindWord = s.kind === "routine" ? "rutinen" : s.kind === "webhook" ? "webhooken" : "bevakningen";
  return {
    busy,
    relayInbox,
    runNow,
    runLabel,
    toggle: toggle!,
    toggleLabel,
    groupOpen,
    setGroupOpen,
    saveGroup,
    menu: (open, edit) => {
      const items: RowMenuItem[] = [{ key: "open", label: "Visa detaljer", onSelect: open }];
      // The quick actions too: on a touch screen the row shows only "…".
      if (runNow) items.push({ key: "run", label: runLabel, onSelect: runNow });
      items.push({ key: "toggle", label: toggleLabel, onSelect: toggle! });
      if (edit && !relayInbox) items.push({ key: "edit", label: "Ändra", onSelect: edit });
      if (saveGroup) items.push({ key: "group", label: a.group ? "Byt grupp …" : "Lägg i grupp …", onSelect: () => setGroupOpen(true) });
      if (del) {
        const run = del;
        items.push({
          key: "delete",
          label: "Radera …",
          separatorBefore: true,
          onSelect: () => act(run),
          confirm: { title: `Radera ${kindWord}?`, text: delText, action: "Radera" },
        });
      }
      return items;
    },
  };
}
