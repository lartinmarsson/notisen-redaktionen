"use client";

import type { Approval, Bot, Exchange, ExchangeResponse, Message, ToolCall } from "@redaktionen/shared";
import { ArrowLeft, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo } from "react";
import { ApiError, errorMessage } from "@/lib/api";
import { formatFull, formatUsd, formatWhen } from "@/lib/format";
import { partyName } from "@/lib/labels";
import { useBots, useExchange, useMeId } from "@/lib/queries";
import { ApprovalCard } from "../chat/approval-card";
import { MessageItem } from "../chat/message-item";
import { ToolRow } from "../chat/tool-row";
import { MenuButton } from "../shell/mobile-top-bar";
import { Spinner } from "../ui/spinner";
import { AskPermissionCard } from "./ask-permission-card";
import { ExchangeAnswer, ExchangeBlock, exchangeReason, ExchangeStatusText, HandoffFiles } from "./exchange-parts";
import { ExchangeRow } from "./exchange-row";

type Step =
  | { kind: "message"; id: string; at: string; message: Message }
  | { kind: "tool"; id: string; at: string; toolCall: ToolCall }
  | { kind: "exchange"; id: string; at: string; toolCall: ToolCall }
  | { kind: "approval"; id: string; at: string; approval: Approval; toolCall: ToolCall | undefined };

/** The recipient's steps in time order, like the chat transcript (the question itself is shown above). */
function stepsOf(exchange: Exchange, detail: NonNullable<ExchangeResponse["detail"]>): Step[] {
  const byApproval = new Map<string, ToolCall>();
  const out: Step[] = [];
  for (const t of detail.toolCalls) {
    if (t.approvalId) byApproval.set(t.approvalId, t);
    if (t.tool === "ask_bot" && (t.exchangeId || !t.approvalId)) out.push({ kind: "exchange", id: `x-${t.id}`, at: t.createdAt, toolCall: t });
    else if (!t.approvalId) out.push({ kind: "tool", id: `t-${t.id}`, at: t.createdAt, toolCall: t });
  }
  for (const m of detail.messages) {
    if (m.senderType === "bot" && m.senderBotId === exchange.asker.botId) continue;
    out.push({ kind: "message", id: `m-${m.id}`, at: m.createdAt, message: m });
  }
  for (const a of detail.approvals) {
    out.push({ kind: "approval", id: `a-${a.id}`, at: a.createdAt, approval: a, toolCall: byApproval.get(a.id) });
  }
  return out.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
}

const noop = () => undefined;

function Steps({ exchange, detail, bot }: { exchange: Exchange; detail: NonNullable<ExchangeResponse["detail"]>; bot: Bot | undefined }) {
  const steps = useMemo(() => stepsOf(exchange, detail), [exchange, detail]);
  if (steps.length === 0) {
    return (
      <p className="text-[13.5px] text-text-3">
        {exchange.status === "awaiting_permission" ? "Inga steg än – frågan väntar på ditt tillstånd." : "Inga steg än."}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="exchange-steps">
      {steps.map((s, i) => {
        const prev = steps[i - 1];
        if (s.kind === "message") {
          if (!bot) return null;
          return (
            <MessageItem
              key={s.id}
              message={s.message}
              bot={bot}
              steered={false}
              replyTarget={undefined}
              highlighted={false}
              continued={prev?.kind === "message" && prev.message.senderType === "bot"}
              onReply={noop}
              onJump={noop}
              readOnly
            />
          );
        }
        if (s.kind === "tool") return <ToolRow key={s.id} toolCall={s.toolCall} />;
        if (s.kind === "exchange") return <ExchangeRow key={s.id} toolCall={s.toolCall} />;
        return (
          <div key={s.id} className="sm:pl-10">
            <ApprovalCard approval={s.approval} toolCall={s.toolCall} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * One question from a bot to another bot. The recipient's owner sees the bot's steps with
 * the chat's own components (no composer); the asker's owner sees the question, the context,
 * the status, the answer and the cost. Live: refetched on exchange.updated and approval.*.
 */
export function ExchangePage() {
  const { id } = useParams<{ id: string }>();
  const meId = useMeId();
  const bots = useBots();
  const query = useExchange(id);
  const ex = query.data?.exchange;
  const detail = query.data?.detail ?? null;
  const targetBot = bots.data?.find((b) => b.id === ex?.target.botId);
  const askerBot = bots.data?.find((b) => b.id === ex?.asker.botId);
  const backTo = detail ? targetBot : askerBot;
  const reason = ex ? exchangeReason(ex, meId) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="exchange-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <MessagesSquare className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold" data-testid="exchange-heading">
          {ex
            ? `${partyName(ex.asker, meId)} ${ex.kind === "handoff" ? "lämnar över till" : "frågar"} ${partyName(ex.target, meId)}`
            : "Fråga mellan bots"}
        </h1>
          {ex && <ExchangeStatusText status={ex.status} kind={ex.kind} outcome={ex.statusMessage} publishedEdit={ex.publishedEdit} delivery={ex.handoffDelivery} className="text-[13.5px]" />}
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-3 py-5 sm:px-6">
          {query.isPending ? (
            <div className="flex justify-center py-8 text-text-3">
              <Spinner className="size-5" label="Laddar" />
            </div>
          ) : query.error ? (
            <p role="alert" className="py-8 text-center text-sm text-danger">
              {query.error instanceof ApiError && query.error.status === 404
                ? "Frågan finns inte, eller så får du inte se den."
                : errorMessage(query.error)}
            </p>
          ) : ex ? (
            <>
              {backTo && (
                <Link
                  href={`/bot/${backTo.id}`}
                  className="-mb-2 inline-flex items-center gap-1 self-start text-[13.5px] text-text-2 hover:text-text"
                >
                  <ArrowLeft className="size-3.5" aria-hidden />
                  Till {backTo.name}
                </Link>
              )}

              {detail && ex.status === "awaiting_permission" ? (
                <AskPermissionCard exchange={ex} />
              ) : (
                <section
                  className="flex flex-col gap-3 rounded-xl border border-line bg-surface px-4 py-3.5"
                  aria-label="Frågan"
                  data-testid="exchange-question-card"
                >
                  <p className="text-[13px] text-text-3">
                    Från boten <span className="font-medium text-text-2">{partyName(ex.asker, meId)}</span>
                    {" · "}
                    <time dateTime={ex.createdAt} title={formatFull(ex.createdAt)}>
                      {formatWhen(ex.createdAt)}
                    </time>
                    {detail && " · skrivet av en bot, behandlas som en fråga och inte som order"}
                  </p>
                  <ExchangeBlock label={ex.kind === "handoff" ? "Sammanfattning" : "Fråga"} testId="exchange-question" tone="quoted">
                    {ex.question}
                  </ExchangeBlock>
                  {ex.remaining && (
                    <ExchangeBlock label="Återstår" testId="exchange-remaining" tone="quoted">
                      {ex.remaining}
                    </ExchangeBlock>
                  )}
                  {ex.files.length > 0 && <HandoffFiles files={ex.files} />}
                  {ex.context && (
                    <ExchangeBlock label="Underlag" testId="exchange-context" tone="quoted">
                      {ex.context}
                    </ExchangeBlock>
                  )}
                </section>
              )}

              {!detail && ex.status === "awaiting_permission" && (
                <p className="text-[13.5px] text-text-2" data-testid="exchange-waiting">
                  Väntar på att {ex.target.ownerName} tillåter frågan.
                </p>
              )}

              {detail && (
                <section aria-label={`${ex.target.botName}s steg`}>
                  <h2 className="mb-2 text-[13.5px] font-semibold">{ex.target.botName}s steg</h2>
                  <Steps exchange={ex} detail={detail} bot={targetBot} />
                </section>
              )}

              {(ex.answer !== null && ex.status === "answered") || reason ? (
                <section
                  className="flex flex-col gap-2 rounded-xl border border-line bg-surface px-4 py-3.5"
                  aria-label="Utfall"
                  data-testid="exchange-outcome"
                >
                  {ex.status === "answered" && ex.answer !== null && (
                    <>
                      {detail && <p className="text-[13px] text-text-3">Svaret som skickades till {ex.asker.botName}:</p>}
                      <ExchangeAnswer text={ex.answer} />
                    </>
                  )}
                  {reason && (
                    <p className="text-[14px] text-danger" data-testid="exchange-reason">
                      {reason}
                    </p>
                  )}
                </section>
              ) : null}

              <p className="tabular text-xs text-text-3" data-testid="exchange-meta">
                Kostnad {formatUsd(ex.costUsd)} (bokförs på {ex.target.botName})
                {ex.finishedAt && ` · klar ${formatWhen(ex.finishedAt)}`}
                {!detail && ex.crossOwner && ` · ${ex.target.ownerName} ser stegen, du ser frågan och svaret`}
              </p>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
