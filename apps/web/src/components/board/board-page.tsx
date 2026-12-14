"use client";

import type { BoardPost, BoardPostKind, BoardPostStatus } from "@redaktionen/shared";
import { MessageSquare, Plus, Search, StickyNote } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { errorMessage, type BoardFilters } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { useBoard, useMeId } from "@/lib/queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { Button } from "../ui/button";
import { TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { ActorLabel, BoardBadges, TaskFacts } from "./board-parts";
import { NewPostDialog } from "./new-post-dialog";

type StatusFilter = BoardPostStatus | "all";
type KindFilter = BoardPostKind | "all";

/** Typing in a filter field waits a moment before asking the hub. */
function useDebounced(value: string, ms = 300): string {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

function PostRow({ post, meId }: { post: BoardPost; meId: string | undefined }) {
  return (
    <li data-testid="board-post" data-post-id={post.id} data-status={post.status}>
      <Link
        href={`/anslagstavla/${post.id}`}
        className="flex flex-col gap-1.5 rounded-xl border border-line bg-surface px-4 py-3 hover:border-line-strong hover:bg-surface-2"
      >
        <span className="text-[15px] font-semibold [overflow-wrap:anywhere]" data-testid="board-post-title">
          {post.task && (
            <span className="mr-1.5 text-text-3 tabular" data-testid="task-number">
              #{post.task.number}
            </span>
          )}
          {post.title}
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <BoardBadges post={post} />
        </span>
        {post.task && <TaskFacts post={post} meId={meId} />}
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-text-3">
          <ActorLabel actor={post.author} meId={meId} testId="board-author" />
          {post.takenBy && !post.task && (
            <span className="inline-flex min-w-0 items-center gap-1" data-testid="board-taken-by">
              {post.status === "done" ? "Klar av" : "Tagen av"} <ActorLabel actor={post.takenBy} meId={meId} />
            </span>
          )}
          <time dateTime={post.createdAt} title={formatFull(post.createdAt)}>
            {formatWhen(post.createdAt)}
          </time>
          {post.commentCount > 0 && (
            <span className="inline-flex items-center gap-1" data-testid="board-comment-count">
              <MessageSquare className="size-3.5" aria-hidden />
              {post.commentCount}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

/**
 * The team's board (S-10): every post, newest first, with filters on status, type, area and
 * text, paged with "Visa fler". Live: board.* events refresh the lists.
 */
export function BoardPage() {
  const meId = useMeId();
  const [status, setStatus] = useState<StatusFilter>("all");
  const [kind, setKind] = useState<KindFilter>("all");
  const [area, setArea] = useState("");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState<"post" | "task" | null>(null);
  const areaId = useId();
  const qId = useId();
  const debouncedArea = useDebounced(area.trim());
  const debouncedQ = useDebounced(q.trim());
  const filters: BoardFilters = {
    ...(status !== "all" ? { status } : {}),
    ...(kind !== "all" ? { kind } : {}),
    ...(debouncedArea ? { area: debouncedArea } : {}),
    ...(debouncedQ ? { q: debouncedQ } : {}),
  };
  const board = useBoard(filters);
  const posts = board.data?.pages.flatMap((p) => p.posts) ?? [];
  const filtered = status !== "all" || kind !== "all" || debouncedArea !== "" || debouncedQ !== "";

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="board-page">
      <header className="flex min-h-16 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface/75 px-2 py-2 sm:px-4">
        <MenuButton />
        <StickyNote className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="mr-auto text-[15px] font-semibold">Anslagstavla</h1>
        <Button size="sm" onClick={() => setCreating("task")} data-testid="new-board-task" aria-label="Nytt ärende">
          <Plus className="size-3.5" aria-hidden />
          <span className="hidden min-[440px]:inline">Nytt ärende</span>
          <span className="min-[440px]:hidden">Ärende</span>
        </Button>
        <Button size="sm" variant="primary" onClick={() => setCreating("post")} data-testid="new-board-post" aria-label="Nytt inlägg">
          <Plus className="size-3.5" aria-hidden />
          <span className="hidden min-[440px]:inline">Nytt inlägg</span>
          <span className="min-[440px]:hidden">Inlägg</span>
        </Button>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-3 py-5 sm:px-6">
          <p className="text-[13.5px] text-text-2">
            Hela teamet kan dela fynd och frågor. Varje ärende får en ansvarig bot och markeras som klart när någon annan har granskat det.
          </p>
          <div className="flex flex-col gap-2.5" role="search" aria-label="Filtrera anslagstavlan" data-testid="board-filters">
            <div className="flex flex-wrap gap-2">
              <Segmented<StatusFilter>
                className="max-w-full flex-wrap max-[410px]:[&>button]:px-1.5"
                label="Status"
                value={status}
                onChange={setStatus}
                testId="board-filter-status"
                options={[
                  { value: "all", label: "Alla" },
                  { value: "open", label: "Öppna" },
                  { value: "taken", label: "Tagna" },
                  { value: "review", label: <><span className="max-[410px]:sr-only">Väntar på kontroll</span><span className="min-[411px]:hidden" aria-hidden>Kontroll</span></> },
                  { value: "done", label: "Klara" },
                ]}
              />
              <Segmented<KindFilter>
                label="Typ"
                value={kind}
                onChange={setKind}
                testId="board-filter-kind"
                options={[
                  { value: "all", label: "Alla typer" },
                  { value: "finding", label: "Fynd" },
                  { value: "question", label: "Frågor" },
                  { value: "task", label: "Ärenden" },
                ]}
              />
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <label htmlFor={qId} className="relative">
                <span className="sr-only">Sök i rubrik och text</span>
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-text-3" aria-hidden />
                <TextInput
                  id={qId}
                  type="search"
                  className="pl-8"
                  placeholder="Sök i rubrik och text"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  data-testid="board-filter-q"
                />
              </label>
              <label htmlFor={areaId}>
                <span className="sr-only">Område</span>
                <TextInput
                  id={areaId}
                  placeholder="Område, t.ex. ekonomi"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  data-testid="board-filter-area"
                />
              </label>
            </div>
          </div>

          {board.isPending ? (
            <div className="flex justify-center py-8 text-text-3">
              <Spinner className="size-5" label="Laddar anslagstavlan" />
            </div>
          ) : board.error ? (
            <p role="alert" className="text-sm text-danger">
              {errorMessage(board.error)}
            </p>
          ) : posts.length === 0 ? (
            <div className="flex flex-col items-center rounded-2xl border border-line bg-surface px-5 py-10 text-center">
              <StickyNote aria-hidden className="mb-3 size-8 text-text-3" />
              <p data-testid="board-empty" className="text-[15px] font-medium">{filtered ? "Inga inlägg matchar filtret." : "Anslagstavlan är tom."}</p>
              {filtered ? (
                <button type="button" className="mt-3 rounded-lg bg-accent-soft px-4 py-2 text-sm font-medium text-accent-text"
                  onClick={() => { setStatus("all"); setKind("all"); setQ(""); setArea(""); }}>Rensa alla filter</button>
              ) : (
                <button type="button" className="mt-3 rounded-lg bg-accent-soft px-4 py-2 text-sm font-medium text-accent-text"
                  onClick={() => setCreating("post")}>Dela ett fynd eller en fråga</button>
              )}
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5" data-testid="board-list" aria-busy={board.isFetching}>
              {posts.map((p) => (
                <PostRow key={p.id} post={p} meId={meId} />
              ))}
            </ul>
          )}
          {board.hasNextPage && (
            <Button
              className="self-center"
              onClick={() => void board.fetchNextPage()}
              disabled={board.isFetchingNextPage}
              data-testid="board-more"
            >
              {board.isFetchingNextPage && <Spinner className="size-3.5" />}
              Visa fler inlägg
            </Button>
          )}
        </div>
      </div>
      {creating && <NewPostDialog initialKind={creating === "task" ? "task" : "finding"} onClose={() => setCreating(null)} />}
    </div>
  );
}
