"use client";

import type { Bot, Routine } from "@redaktionen/shared";
import { Dialog as RDialog } from "radix-ui";
import { Pause, Play, X, Zap } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { Automation } from "@/lib/automations";
import { formatAhead, formatFull, formatWhen } from "@/lib/format";
import { DELIVERY_LABELS, TIER_LABELS } from "@/lib/labels";
import { BotAvatar } from "../ui/avatar";
import { Button, IconButton } from "../ui/button";
import { RowMenu } from "../ui/row-menu";
import { StatusDot, TYPE_LABELS, TypeIcon } from "../ui/status";
import { CopyField } from "../proactive/parts";
import { draftFromRoutine, RoutineEditor } from "../proactive/routine-editor";
import { RoutineHistory } from "../proactive/routines-tab";
import { Rules, ScanSettingsForm } from "../proactive/suggestions-tab";
import { BoardTriggerHistory, SecretReveal, WebhookHistory } from "../proactive/triggers-tab";
import { ConnectorPollLog, ConnectorTriggerFacts, ConnectorTriggerForm, ConnectorTriggerHistory } from "../proactive/connector-trigger-parts";
import { OpenRunDone } from "../details/use-open-run";
import { statusOf } from "./automation-row";
import { useAutomationActions } from "./use-automation-actions";
import { BriefDetail } from "./brief-detail";
import { useNotificationSettings } from "@/lib/proactive-queries";

function BriefDetailLoaded() {
  const { data } = useNotificationSettings();
  return data ? <BriefDetail settings={data} /> : null;
}
import { api } from "@/lib/api";
import { upsertBoardTrigger, upsertConnectorTrigger, upsertRoutine, upsertWebhook } from "@/lib/proactive-queries";
import { useBots, useMeId } from "@/lib/queries";
import { useSkills } from "@/lib/skills-queries";
import { GroupDialog } from "../ui/group-field";
import { openSkill, SkillSelect } from "../skills/skill-parts";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "../ui/toast";
import { SlackChannelSetting } from "../slack/slack-channel-fact";
import { SlackWatch } from "./slack-watch";

function ReportMandate({ routine }: { routine: Routine }) {
  const me = useMeId();
  const bots = useBots();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const source = bots.data?.find(b => b.id === routine.botId && b.ownerId === me);
  if (!source || !routine.reportMandate) return null;
  async function revoke() {
    setBusy(true);
    try {
      const updated = await api.updateRoutine(routine.id, { revokeReportMandate: true });
      upsertRoutine(qc, updated.routine);
      toast.info(routine.reportReview ? "Källgranskningen är avstängd. Slack-bevakningen finns kvar." :
        "Rättelsemandatet är återkallat. Slack-bevakningen finns kvar.");
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2 rounded-lg border border-line p-3 text-[13.5px]" data-testid="report-mandate">
      <h3 className="font-medium">{routine.reportReview ? "Källgranskning av felanmälningar" : "Mandat för felanmälningar"}</h3>
      {routine.reportReview ? (
        <p className="text-text-2">{source.name} jämför anmälan med artikeln i HUB och söker efter källan. Du får en rekommendation och tre val i chatten. Bevakningen ändrar inget på egen hand.</p>
      ) : <>
      <p className="text-text-2">
        Slack läses i bakgrunden. Vid en matchande anmälan i HUB får {source.name} kontrollera källan,
        rätta en entydigt felaktig tidsuppgift eller avfärda en motbevisad anmälan efter två samstämmiga
        granskningar. En rättelse loggas i Atlas och kontrolleras mot Relay.
      </p>
      <p className="text-text-2">Osäkra fall och avpubliceringar kräver ditt beslut. Inget skickas till läsaren.</p>
      </>}
      <p className="text-text-3">Om du ändrar uppgiften, schemat, färdigheten eller leveransen upphör mandatet.</p>
      <Button variant="secondary" disabled={busy} onClick={() => void revoke()} data-testid="revoke-report-mandate">
        {routine.reportReview ? "Stäng av källgranskning" : "Återkalla rättelsemandatet"}
      </Button>
    </section>
  );
}

function PublicationMandate({ routine }: { routine: Routine }) {
  const me = useMeId();
  const bots = useBots();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const grant = routine.newsMandate;
  const source = bots.data?.find(b => b.id === routine.botId && b.ownerId === me);
  if (!grant || !source || grant.sourceBotId !== source.id) return null;
  const target = bots.data?.find(b => b.id === grant.targetBotId && b.ownerId === me);
  async function revoke() {
    setBusy(true);
    try {
      const updated = await api.updateRoutine(routine.id, { revokeNewsMandate: true });
      upsertRoutine(qc, updated.routine);
      toast.info("Publiceringsmandatet är återkallat. Rutinen finns kvar.");
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2 rounded-lg border border-line p-3 text-[13.5px]" data-testid="news-mandate">
      <h3 className="font-medium">Publiceringsmandat</h3>
      <p className="text-text-2">
        {source.name} får lämna över tips till {target?.name ?? "den utsedda boten"} för publicering i{" "}
        {grant.category === "sverige" ? "Sverige och Blåljus" : "Världen"} utan extra godkännande.
        {grant.allowFollowups && " Mandatet omfattar även uppföljningar."}
      </p>
      <p className="text-text-3">Om du ändrar uppgiften, schemat, färdigheten eller leveransen upphör mandatet.</p>
      <Button variant="secondary" disabled={busy} onClick={() => void revoke()} data-testid="revoke-news-mandate">
        Återkalla mandat
      </Button>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-text-3">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

/** The routine's skill by name, opening it; "Ingen" without. */
function SkillName({ botId, skillId }: { botId: string; skillId: string | null }) {
  const skills = useSkills(botId);
  if (!skillId) return <span data-testid="detail-skill">Ingen</span>;
  const skill = skills.data?.find((x) => x.id === skillId);
  return (
    <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => openSkill(botId, skillId)} data-testid="detail-skill">
      {skill?.name ?? "Färdighet"}
    </button>
  );
}

function Body({ a, bot, editing, setEditing }: { a: Automation; bot: Bot | undefined; editing: boolean; setEditing: (e: boolean) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const botName = bot?.name ?? "Boten";
  const actions = useAutomationActions(a, botName);
  // A new webhook secret lives only here, in memory, until closed.
  const [secret, setSecret] = useState<string | null>(null);
  const s = a.source;
  const { relayInbox } = actions;
  const configurableTrigger = !relayInbox && (s.kind === "webhook" || s.kind === "board" || s.kind === "connector");

  if (editing && s.kind === "routine") {
    return (
      <RoutineEditor
        botId={s.routine.botId}
        routineId={s.routine.id}
        initial={draftFromRoutine(s.routine)}
        onCancel={() => setEditing(false)}
        onDone={() => setEditing(false)}
      />
    );
  }

  if (editing && s.kind === "connector" && bot) {
    return <ConnectorTriggerForm bot={bot} kind={s.trigger.kind} trigger={s.trigger} onDone={() => setEditing(false)} />;
  }

  const rotate =
    s.kind === "webhook" && !relayInbox
      ? () =>
          void api
            .rotateWebhook(s.webhook.id)
            .then((res) => {
              upsertWebhook(qc, res.webhook);
              setSecret(res.secret);
            })
            .catch((err: unknown) => toast.error(err))
      : null;

  const editable = s.kind === "routine" || (s.kind === "connector" && !!bot);
  const menu = actions.menu(() => undefined, editable ? () => setEditing(true) : null).filter((i) => i.key !== "open");
  if (rotate) {
    menu.splice(menu.length - 1, 0, {
      key: "rotate",
      label: "Byt hemlighet …",
      onSelect: rotate,
      confirm: { title: "Byta hemlighet?", text: "Den gamla slutar fungera direkt, så avsändaren måste få den nya.", action: "Byt hemlighet" },
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {a.attention && (
        <p className="rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px] text-attention" data-testid="automation-attention-reason">
          {a.attention}
        </p>
      )}
      {/* At most one primary button: Kör nu when there is one, else Återuppta. */}
      {s.kind !== "brief" && s.kind !== "scan" && (
        <div className="flex flex-wrap items-center gap-2" data-testid="automation-detail-actions">
          {actions.runNow && (
            <Button variant="primary" disabled={actions.busy} onClick={actions.runNow} data-testid="detail-run-now">
              <Zap className="size-4" aria-hidden />
              {actions.runLabel}
            </Button>
          )}
          <Button variant={actions.runNow ? "secondary" : "primary"} disabled={actions.busy} onClick={actions.toggle} data-testid="detail-toggle">
            {a.status === "paused" ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
            {actions.toggleLabel}
          </Button>
          {editable && (
            <Button variant="ghost" onClick={() => setEditing(true)} data-testid="detail-edit">
              Ändra
            </Button>
          )}
          {relayInbox ? (
            <p className="min-w-48 flex-1 text-[13px] leading-relaxed text-text-3">
              Pausen gäller bara i Stringer. Du hanterar prenumerationen i Relay.
            </p>
          ) : (
            <span className="ml-auto">
              <RowMenu label={`Fler val för ${a.name}`} items={menu} alwaysVisible />
            </span>
          )}
        </div>
      )}

      {s.kind === "routine" && <SlackWatch key={s.routine.id} routine={s.routine} />}
      {s.kind === "routine" && s.routine.newsMandate && <PublicationMandate key={s.routine.id} routine={s.routine} />}
      {s.kind === "routine" && s.routine.reportMandate && <ReportMandate key={s.routine.id} routine={s.routine} />}

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
        {relayInbox ? (
          <>
            <Fact label="Källa">Notisen Relay · Messenger</Fact>
            <Fact label="När">Nytt meddelande</Fact>
            <Fact label="Sidor">Alla Facebook-sidor</Fact>
          </>
        ) : (
          <Fact label="När">{a.when}</Fact>
        )}
        {s.kind === "routine" && s.routine.nextRuns.length > 0 && (
          <Fact label="Nästa">
            <ul data-testid="detail-next-runs">
              {s.routine.nextRuns.map((r) => (
                <li key={r} className="tabular">
                  {formatAhead(r)}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {a.lastAt && <Fact label={a.event ? "Senaste" : "Senast körd"}>{formatWhen(a.lastAt)}</Fact>}
        {bot && (
          <Fact label="Bot">
            <span className="inline-flex items-center gap-1.5">
              <BotAvatar avatar={bot.avatar} size={16} />
              {bot.name}
            </span>
          </Fact>
        )}
        {s.kind === "routine" && (
          <>
            <Fact label="Leverans">
              <span data-testid="detail-delivery">
                {DELIVERY_LABELS[s.routine.delivery]}
                {s.routine.delivery === "slack" && s.routine.slackChannelId ? ` · ${s.routine.slackChannelId}` : ""}
              </span>
            </Fact>
            <Fact label="Nivå">{s.routine.tier ? TIER_LABELS[s.routine.tier] : TIER_LABELS.standard}</Fact>
          </>
        )}
        {s.kind === "webhook" && <Fact label="Gräns">{s.webhook.maxPerHour} event per timme</Fact>}
        {s.kind === "connector" && <ConnectorTriggerFacts trigger={s.trigger} Fact={Fact} />}
        {actions.saveGroup && (
          <Fact label="Egen grupp">
            <span className="inline-flex flex-wrap items-center gap-2">
              <span data-testid="detail-group">{a.group ?? "Ingen"}</span>
              <button type="button" className="text-[13px] font-medium text-accent-text hover:underline" onClick={() => actions.setGroupOpen(true)} data-testid="detail-group-change">
                {a.group ? "Ändra" : "Välj grupp"}
              </button>
            </span>
          </Fact>
        )}
        {s.kind === "routine" && (
          <Fact label="Färdighet">
            <SkillName botId={a.botId} skillId={a.skillId} />
          </Fact>
        )}
      </dl>
      {configurableTrigger && (
        <SkillSelect
          id="detail-skill"
          botId={a.botId}
          value={a.skillId}
          onChange={(skillId) =>
            void (s.kind === "webhook"
              ? api.updateWebhook(s.webhook.id, { skillId }).then((r) => upsertWebhook(qc, r.webhook))
              : s.kind === "board"
                ? api.updateBoardTrigger(s.trigger.id, { skillId }).then((r) => upsertBoardTrigger(qc, r.trigger))
                : api.updateConnectorTrigger(s.trigger.id, { skillId }).then((r) => upsertConnectorTrigger(qc, r.trigger))
            ).catch((err: unknown) => toast.error(err))
          }
        />
      )}
      {configurableTrigger && (
        <SlackChannelSetting
          botId={a.botId}
          botName={bot?.name ?? "boten"}
          value={s.kind === "webhook" ? s.webhook.slackChannelId : s.trigger.slackChannelId}
          onSave={async (slackChannelId) => {
            if (s.kind === "webhook") upsertWebhook(qc, (await api.updateWebhook(s.webhook.id, { slackChannelId })).webhook);
            else if (s.kind === "board") upsertBoardTrigger(qc, (await api.updateBoardTrigger(s.trigger.id, { slackChannelId })).trigger);
            else upsertConnectorTrigger(qc, (await api.updateConnectorTrigger(s.trigger.id, { slackChannelId })).trigger);
          }}
        />
      )}
      {actions.saveGroup && actions.groupOpen && (
        <GroupDialog open onOpenChange={actions.setGroupOpen} name={a.name} current={a.group} onSave={actions.saveGroup} />
      )}

      {(relayInbox || a.task) && s.kind !== "scan" && s.kind !== "brief" && (
        <div>
          <h3 className="mb-1 text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">Uppgift</h3>
          <p className="text-[14px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="detail-task">
            {relayInbox ? `${bot?.name ?? "Ralle"} aviserar dig bara i chatten. Inga automatiska svar skickas.` : a.task}
          </p>
        </div>
      )}

      {s.kind === "webhook" &&
        (secret && !relayInbox ? (
          <SecretReveal secret={secret} webhook={s.webhook} onClose={() => setSecret(null)} />
        ) : (
          <div className="flex flex-col gap-1">
            <CopyField label="Adress" value={s.webhook.url} testId="webhook-row-url" />
            {!relayInbox && <p className="text-xs text-text-3">Hemligheten skapades {formatWhen(s.webhook.secretCreatedAt)}.</p>}
          </div>
        ))}

      {bot && s.kind === "scan" && <ScanSettingsForm bot={bot} scan={s.scan} />}
      {bot && s.kind === "scan" && <Rules bot={bot} />}
      {s.kind === "brief" && <BriefDetailLoaded />}

      {(s.kind === "routine" || s.kind === "webhook" || s.kind === "board" || s.kind === "connector") && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">Historik</h3>
          <div className="rounded-lg border border-line px-3 py-1">
            {s.kind === "routine" && <RoutineHistory routine={s.routine} />}
            {s.kind === "webhook" && <WebhookHistory webhook={s.webhook} />}
            {s.kind === "board" && <BoardTriggerHistory trigger={s.trigger} />}
            {s.kind === "connector" && <ConnectorTriggerHistory trigger={s.trigger} />}
          </div>
          {s.kind === "connector" && <ConnectorPollLog trigger={s.trigger} />}
        </section>
      )}
      {s.kind === "routine" && (
        <p className="text-xs text-text-3">
          Skapad {formatFull(s.routine.createdAt)}
          {s.routine.proposedByBot ? " · föreslagen av boten" : ""}
        </p>
      )}
      {s.kind === "brief" && (
        <Link href="/?installningar=notiser" className="text-[13.5px] font-medium text-accent-text hover:underline">
          Arbetstid och notiser
        </Link>
      )}
    </div>
  );
}

/** One automation in full: what, when, history, edit and the rest. A side sheet; full screen on a phone. */
export function AutomationDetail({
  a,
  bot,
  editing,
  setEditing,
  onClose,
}: {
  a: Automation | null;
  bot: Bot | undefined;
  editing: boolean;
  setEditing: (e: boolean) => void;
  onClose: () => void;
}) {
  return (
    <RDialog.Root open={a !== null} onOpenChange={(o) => !o && onClose()}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-40 bg-black/25 dark:bg-black/55" />
        <RDialog.Content
          className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-line bg-surface shadow-pop focus:outline-none sm:w-[min(100vw,560px)]"
          data-testid="automation-detail"
          data-key={a?.key}
        >
          {a && (
            <>
              <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-line">
                  <TypeIcon type={a.kind} />
                </span>
                <div className="min-w-0 flex-1">
                  <RDialog.Title className="truncate text-[15px] font-semibold" data-testid="detail-title">
                    {a.name}
                  </RDialog.Title>
                  <RDialog.Description className="flex items-center gap-2 text-[12.5px] text-text-3">
                    {TYPE_LABELS[a.kind]}
                    <StatusDot tone={statusOf(a).tone} label={statusOf(a).label} />
                  </RDialog.Description>
                </div>
                <RDialog.Close asChild>
                  <IconButton label="Stäng" data-testid="detail-close">
                    <X className="size-4" aria-hidden />
                  </IconButton>
                </RDialog.Close>
              </div>
              <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">
                <OpenRunDone.Provider value={onClose}>
                  <Body a={a} bot={bot} editing={editing} setEditing={setEditing} />
                </OpenRunDone.Provider>
              </div>
            </>
          )}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
