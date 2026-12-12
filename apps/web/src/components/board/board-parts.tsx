"use client";

import type { BoardActor, BoardPost, BoardPostStatus, User } from "@redaktionen/shared";
import { Bot as BotIcon, ShieldAlert, User as UserIcon } from "lucide-react";
import { BOARD_KIND_LABELS, BOARD_STATUS_LABELS, TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_STUCK_LABELS } from "@/lib/labels";
import { formatFull } from "@/lib/format";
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
  review: "accent",
  done: "ok",
};

/** A task's chips: status ("Fastnat" when stuck), priority (not normal) and area. */
function TaskBadges({ post }: { post: BoardPost }) {
  const task = post.task!;
  return (
    <>
      {task.stuck ? (
        <span title={TASK_STUCK_LABELS[task.stuck]}>
          <Badge tone="danger">
            <span data-testid="board-status" data-status="stuck">
              Fastnat
            </span>
          </Badge>
        </span>
      ) : (
        <Badge tone={STATUS_TONE[post.status]}>
          <span data-testid="board-status" data-status={post.status}>
            {TASK_STATUS_LABELS[post.status]}
          </span>
        </Badge>
      )}
      <Badge>
        <span data-testid="board-kind" data-kind={post.kind}>
          {BOARD_KIND_LABELS[post.kind]}
        </span>
      </Badge>
      {task.priority !== "normal" && (
        <Badge tone={task.priority === "urgent" ? "danger" : task.priority === "high" ? "attention" : "neutral"}>
          <span data-testid="task-priority">Prio {TASK_PRIORITY_LABELS[task.priority].toLowerCase()}</span>
        </Badge>
      )}
      {post.area && (
        <Badge>
          <span data-testid="board-area">{post.area}</span>
        </Badge>
      )}
      {post.tainted && <TaintedBadge />}
    </>
  );
}

export function BoardBadges({ post }: { post: BoardPost }) {
  if (post.task) return <TaskBadges post={post} />;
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

/** A task's facts on its card and page: responsible bot, checker, deadline and "Klart när". */
export function TaskFacts({ post, meId, full = false }: { post: BoardPost; meId: string | undefined; full?: boolean }) {
  const task = post.task!;
  const late = task.stuck === "deadline";
  return (
    <span className="flex flex-col gap-1 text-[12.5px] text-text-2" data-testid="task-facts">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        {post.takenBy && (
          <span className="inline-flex min-w-0 items-center gap-1" data-testid="task-assignee">
            Ansvarig <ActorLabel actor={post.takenBy} meId={meId} />
          </span>
        )}
        <span className="inline-flex min-w-0 items-center gap-1" data-testid="task-verifier">
          Kontrollant{" "}
          {task.verifier ? (
            <ActorLabel actor={task.verifier} meId={meId} />
          ) : (
            <ActorLabel actor={{ ...post.author, type: "user", botId: null, botName: null }} meId={meId} />
          )}
        </span>
        {task.deadline && (
          <span className={late ? "font-medium text-danger" : undefined} data-testid="task-deadline">
            Deadline <time dateTime={task.deadline}>{formatFull(task.deadline)}</time>
          </span>
        )}
        {task.reopenCount > 0 && <span data-testid="task-reopen-count">Underkänt {task.reopenCount} gång{task.reopenCount === 1 ? "" : "er"}</span>}
      </span>
      <span className={full ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "line-clamp-2 [overflow-wrap:anywhere]"} data-testid="task-expected">
        <span className="font-medium text-text">Klart när:</span> {task.expected}
      </span>
      {task.stuck && (
        <span className="font-medium text-danger" data-testid="task-stuck">
          Fastnat: {TASK_STUCK_LABELS[task.stuck]}
        </span>
      )}
    </span>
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
  if (post.task) {
    // Tasks change through hand-in and check (POST /board/:id/verify), not PATCH.
    return {
      take: false,
      release: false,
      done: false,
      reopen: false,
      remove: admin || author,
      assign: post.status === "taken" && change,
      verify: post.status === "review" && (admin || (author && !post.task.verifier)),
    };
  }
  return {
    verify: false,
    take: post.status === "open",
    release: post.status === "taken" && change,
    done: post.status !== "done" && change,
    reopen: post.status === "done" && change,
    remove: admin || author,
    assign: post.status === "open" || (post.status === "taken" && change),
  };
}
