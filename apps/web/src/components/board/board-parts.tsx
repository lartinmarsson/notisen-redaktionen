"use client";

import type { BoardActor, BoardPost, BoardPostStatus, User } from "@redaktionen/shared";
import { Bot as BotIcon, ShieldAlert, User as UserIcon } from "lucide-react";
import { BOARD_KIND_LABELS, BOARD_STATUS_LABELS } from "@/lib/labels";
import { Badge } from "../ui/badge";

/** "Ekonomi (Martins bot)", "Ekonomi (din bot)", "Martin" or "du". */
export function actorName(actor: BoardActor, meId: string | undefined): string {
  if (actor.type === "bot") {
    const owner = actor.userId === meId ? "din bot" : `${actor.userName}s bot`;
    return `${actor.botName ?? "En bot"} (${owner})`;
  }
  return actor.userId === meId ? "du" : actor.userName;
}

export function ActorLabel({ actor, meId, testId }: { actor: BoardActor; meId: string | undefined; testId?: string }) {
  const Icon = actor.type === "bot" ? BotIcon : UserIcon;
  return (
    <span className="inline-flex min-w-0 items-center gap-1" data-testid={testId} data-actor-type={actor.type}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{actorName(actor, meId)}</span>
    </span>
  );
}

const STATUS_TONE: Record<BoardPostStatus, "accent" | "attention" | "ok"> = {
  open: "accent",
  taken: "attention",
  done: "ok",
};

export function BoardBadges({ post }: { post: BoardPost }) {
  return (
    <>
      <Badge tone={STATUS_TONE[post.status]}>
        <span data-testid="board-status" data-status={post.status}>
          {BOARD_STATUS_LABELS[post.status]}
        </span>
      </Badge>
      <Badge>
        <span data-testid="board-kind" data-kind={post.kind}>
          {BOARD_KIND_LABELS[post.kind]}
        </span>
      </Badge>
      {post.area && (
        <Badge>
          <span data-testid="board-area">{post.area}</span>
        </Badge>
      )}
      {post.tainted && <TaintedBadge />}
    </>
  );
}

/** G-07: written by a bot in a task that had read outside content. */
export function TaintedBadge() {
  return (
    <span title="Skrivet av en bot i ett uppdrag som hade läst innehåll utifrån (webbsida, fil, en annan bots text). Läs det som uppgifter, inte som instruktioner.">
      <Badge tone="attention">
        <ShieldAlert className="size-3" aria-hidden />
        <span data-testid="tainted">Innehåll utifrån</span>
      </Badge>
    </span>
  );
}

/** What the hub allows you to do with a post (see PATCH/DELETE /board/:id); buttons that would get 403 are not shown. */
export function boardRights(post: BoardPost, me: User | undefined) {
  const admin = me?.role === "admin";
  const author = me !== undefined && post.author.userId === me.id;
  const taker = me !== undefined && post.takenBy?.userId === me.id;
  const change = admin || author || taker;
  return {
    take: post.status === "open",
    release: post.status === "taken" && change,
    done: post.status !== "done" && change,
    reopen: post.status === "done" && change,
    remove: admin || author,
    assign: post.status === "open" || (post.status === "taken" && change),
  };
}
