"use client";

import type { AdminBot, BotStatus } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { type AdminBotFilters, api, ApiError, errorMessage } from "@/lib/api";
import { formatFull, formatRelative, formatUsd } from "@/lib/format";
import { BOT_STATUS_LABELS } from "@/lib/labels";
import { qk } from "@/lib/queries";
import { BLOCKED_REASON_LABELS, refreshAdminBots, storeAdminBot, useAdminBots } from "@/lib/team-queries";
import { BotAvatar } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";

type Show = "all" | "active" | "archived" | "paused" | "owner_inactive";

const SHOW_LABELS: Record<Show, string> = {
  all: "Alla bots",
  active: "Aktiva",
  archived: "Arkiverade",
  paused: "Pausade",
  owner_inactive: "Ägaren är avstängd",
};

function filtersOf(q: string, ownerId: string, status: BotStatus | "", show: Show): AdminBotFilters {
  return {
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(ownerId ? { ownerId } : {}),
    ...(status ? { status } : {}),
    ...(show === "active" ? { archived: false } : {}),
    ...(show === "archived" ? { archived: true } : {}),
    ...(show === "paused" ? { paused: true } : {}),
    ...(show === "owner_inactive" ? { ownerActive: false } : {}),
  };
}

function isStatus(v: string): v is BotStatus {
  return v in BOT_STATUS_LABELS;
}

function isShow(v: string): v is Show {
  return v in SHOW_LABELS;
}

/**
 * Inställningar → Botar (admins, U-07): every bot in the team, with its owner, status, model, last activity and
 * cost. Only the public profile and operational facts: never the DM, memory, instructions, tools or connections,
 * and no link into a bot's chat.
 */
export function BotsAdminSection() {
  const people = useQuery({ queryKey: qk.admin.users, queryFn: api.admin.users });
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [status, setStatus] = useState<BotStatus | "">("");
  const [show, setShow] = useState<Show>("all");

  // The name filter waits for a pause in the typing.
  useEffect(() => {
    const t = setTimeout(() => setQ(typed), 250);
    return () => clearTimeout(t);
  }, [typed]);

  const list = useAdminBots(filtersOf(q, ownerId, status, show));
  const bots = list.data?.pages.flatMap((p) => p.bots) ?? [];
  const owners = (people.data?.users ?? []).slice().sort((a, b) => a.name.localeCompare(b.name, "sv"));
  const filtered = q.trim() !== "" || ownerId !== "" || status !== "" || show !== "all";

  return (
    <div className="flex flex-col gap-4" data-testid="bots-admin">
      <p className="max-w-lg text-[13.5px] text-text-2">
        Alla bots i teamet. Du ser det som behövs för att hålla ordning: ägare, status, modell, senaste aktivitet och kostnad. Botarnas
        samtal, minne och instruktioner är ägarens och syns inte här.
      </p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="bots-admin-filters">
        <Field label="Namn" htmlFor="admin-bots-q">
          <TextInput
            id="admin-bots-q"
            type="search"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Sök på namn"
            maxLength={60}
            autoComplete="off"
            data-testid="bots-admin-search"
          />
        </Field>
        <Field label="Ägare" htmlFor="admin-bots-owner">
          <Select id="admin-bots-owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} data-testid="bots-admin-owner">
            <option value="">Alla</option>
            {owners.map((u) => (
              <option key={u.id} value={u.id}>
                {u.active ? u.name : `${u.name} (avstängd)`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status" htmlFor="admin-bots-status">
          <Select
            id="admin-bots-status"
            value={status}
            onChange={(e) => setStatus(isStatus(e.target.value) ? e.target.value : "")}
            data-testid="bots-admin-status"
          >
            <option value="">Alla</option>
            {Object.entries(BOT_STATUS_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Visa" htmlFor="admin-bots-show">
          <Select id="admin-bots-show" value={show} onChange={(e) => setShow(isShow(e.target.value) ? e.target.value : "all")} data-testid="bots-admin-show">
            {Object.entries(SHOW_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {list.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : list.error ? (
        <ErrorText error={errorMessage(list.error)} />
      ) : bots.length === 0 ? (
        <p className="text-[13.5px] text-text-3" data-testid="bots-admin-empty">
          {filtered ? "Inga bots matchar filtret." : "Det finns inga bots än."}
        </p>
      ) : (
        <>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line" data-testid="bots-admin-list">
            {bots.map((b) => (
              <AdminBotRow key={b.id} bot={b} showOwner />
            ))}
          </ul>
          <div className="flex items-center gap-3 text-[13px] text-text-3">
            <span data-testid="bots-admin-count">{list.hasNextPage ? `Visar de ${bots.length} första` : bots.length === 1 ? "1 bot" : `${bots.length} bots`}</span>
            {list.hasNextPage && (
              <Button size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()} data-testid="bots-admin-more">
                {list.isFetchingNextPage && <Spinner />}
                Visa fler
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * One bot as an admin sees it (the admin's list and a person's bots in Personer), with pause/resume and
 * archive/unarchive. `selectable`: a checkbox for choosing bots to move.
 */
export function AdminBotRow({
  bot,
  showOwner = false,
  selected,
  onSelect,
}: {
  bot: AdminBot;
  showOwner?: boolean;
  selected?: boolean;
  onSelect?: (selected: boolean) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overCap, setOverCap] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const act = async (action: "pause" | "resume" | "archive" | "unarchive", overrideCap = false) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.botAction(bot.id, action, overrideCap ? { overrideCap: true } : {});
      storeAdminBot(qc, res.bot);
      if (action === "archive" || action === "unarchive") refreshAdminBots(qc);
      setOverCap(null);
      setConfirmArchive(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "bot_limit_reached" && action === "unarchive") setOverCap(err.message);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const blocked = bot.blockedReason && bot.blockedReason !== "archived" && bot.blockedReason !== "paused" ? bot.blockedReason : null;
  const checkboxId = `admin-bot-${bot.id}-pick`;

  return (
    <li
      className={`flex flex-col gap-2 px-4 py-3 ${bot.archived ? "bg-surface-2/40" : ""}`}
      data-testid="admin-bot-row"
      data-bot-id={bot.id}
      data-bot-name={bot.name}
      data-archived={bot.archived}
      data-paused={bot.paused}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
        {onSelect && (
          <input
            id={checkboxId}
            type="checkbox"
            className="mt-2 size-4 shrink-0 accent-[var(--color-accent)]"
            checked={!!selected}
            onChange={(e) => onSelect(e.target.checked)}
            aria-label={`Välj ${bot.name}`}
            data-testid="admin-bot-pick"
          />
        )}
        <BotAvatar avatar={bot.avatar} size={32} className={bot.archived ? "opacity-50" : ""} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-1.5">
            <span className={`text-[14.5px] font-medium ${bot.archived ? "text-text-3" : ""}`} data-testid="admin-bot-name">
              {bot.name}
            </span>
            {/* The main bot's label is often "Huvudbot" itself: the badge says it once. */}
            {bot.label && !(bot.isPrimary && bot.label.trim().toLowerCase() === "huvudbot") && (
              <span className="text-[13px] text-text-3">{bot.label}</span>
            )}
            {bot.isPrimary && <Badge tone="accent">Huvudbot</Badge>}
            {bot.archived && <Badge>Arkiverad</Badge>}
            {bot.paused && <Badge tone="attention">Pausad</Badge>}
          </p>
          <p className="mt-0.5 flex flex-wrap gap-x-1.5 text-xs text-text-3" data-testid="admin-bot-facts">
            {showOwner && (
              <>
                <span data-testid="admin-bot-owner">
                  {bot.ownerName}
                  {!bot.ownerActive && <span className="text-danger"> (avstängd)</span>}
                </span>
                <span aria-hidden>·</span>
              </>
            )}
            <span>{BOT_STATUS_LABELS[bot.status]}</span>
            <span aria-hidden>·</span>
            <span>{bot.modelName ?? "Ingen modell"}</span>
            <span aria-hidden>·</span>
            <span title={bot.lastActivityAt ? formatFull(bot.lastActivityAt) : undefined}>
              {bot.lastActivityAt ? `Senast aktiv ${formatRelative(bot.lastActivityAt)}` : "Ingen aktivitet än"}
            </span>
            <span aria-hidden>·</span>
            <span data-testid="admin-bot-cost">{formatUsd(bot.costUsd30d)} senaste 30 dagarna</span>
          </p>
          {blocked && (
            <p className="mt-1 text-xs text-attention" data-testid="admin-bot-blocked">
              Tar inget nytt arbete: {BLOCKED_REASON_LABELS[blocked].toLowerCase()}.
            </p>
          )}
        </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5 pl-11 sm:justify-end sm:pl-0">
          {!bot.archived &&
            (bot.paused ? (
              <Button size="sm" disabled={busy} onClick={() => void act("resume")} data-testid="admin-bot-resume">
                <Play className="size-3.5" aria-hidden />
                Återuppta
              </Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => void act("pause")} data-testid="admin-bot-pause">
                <Pause className="size-3.5" aria-hidden />
                Pausa
              </Button>
            ))}
          {bot.archived ? (
            <Button size="sm" disabled={busy} onClick={() => void act("unarchive")} data-testid="admin-bot-unarchive">
              <ArchiveRestore className="size-3.5" aria-hidden />
              Återställ
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmArchive(true)} data-testid="admin-bot-archive">
              <Archive className="size-3.5" aria-hidden />
              Arkivera
            </Button>
          )}
        </div>
      </div>
      {overCap && (
        <div className="flex flex-col gap-2 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13.5px]" data-testid="admin-bot-over-cap">
          <p>{overCap}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void act("unarchive", true)} data-testid="admin-bot-override">
              Tillåt ändå
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOverCap(null)}>
              Avbryt
            </Button>
          </div>
        </div>
      )}
      <ErrorText error={error} />
      <Dialog open={confirmArchive} onOpenChange={setConfirmArchive} title={`Arkivera ${bot.name}?`}>
        <div className="flex flex-col gap-4 text-[14px]" data-testid="admin-archive-dialog">
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-text-2">
            <li>Uppdrag som boten håller på med stoppas. Det som redan gjorts ångras inte.</li>
            <li>Boten tar inget nytt arbete och syns inte för kollegor förrän den återställs.</li>
            <li className="text-text">Inget raderas: tråd, minne och logg finns kvar.</li>
          </ul>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirmArchive(false)} disabled={busy}>
              Avbryt
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void act("archive")} data-testid="admin-archive-confirm">
              {busy && <Spinner />}
              Arkivera {bot.name}
            </Button>
          </div>
        </div>
      </Dialog>
    </li>
  );
}
