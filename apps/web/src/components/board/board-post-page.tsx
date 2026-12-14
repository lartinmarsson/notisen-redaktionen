"use client";

import type { BoardComment, BoardPost, BoardPostStatus } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpRight, Check, Hand, RotateCcw, Send, StickyNote, Trash2, Undo2, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useId, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { addBoardComment, qk, removeBoardPost, upsertBoardPost, useBoardPost, useBots, useMe, useMeId } from "@/lib/queries";
import { MenuButton } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { ErrorText, Select, TextArea } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";
import { ActorLabel, BoardBadges, boardRights, TaintedBadge, TaskFacts } from "./board-parts";

const COMMENT_KIND_LABELS: Record<BoardComment["kind"], string | null> = {
  comment: null,
  evidence: "Bevis",
  approved: "Godkänt",
  rejected: "Underkänt",
};

/** A person checks a task waiting for the check: Godkänn, or Underkänn with a reason (POST /board/:id/verify). */
function VerifyForm({ post }: { post: BoardPost }) {
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();
  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "reject");
    setError(null);
    try {
      const res = await api.verifyBoardTask(post.id, approve ? { approve } : { approve, reason: reason.trim() });
      qc.setQueryData(qk.boardPost(post.id), res);
      upsertBoardPost(qc, res.post);
      void qc.invalidateQueries({ queryKey: qk.inbox });
      setRejecting(false);
      setReason("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line-strong bg-surface-2 p-3" data-testid="task-verify">
      <p className="text-[13.5px] font-medium">Ärendet väntar på din kontroll. Pröva det mot ”Klart när” innan du godkänner.</p>
      {!rejecting ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy !== null} onClick={() => void decide(true)} data-testid="task-approve">
            {busy === "approve" ? <Spinner className="size-3.5" /> : <Check className="size-4" aria-hidden />}
            Godkänn
          </Button>
          <Button disabled={busy !== null} onClick={() => setRejecting(true)} data-testid="task-reject">
            <X className="size-4" aria-hidden />
            Underkänn
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) void decide(false);
          }}
          data-testid="task-reject-form"
        >
          <label htmlFor={reasonId} className="text-[13.5px] font-medium">
            Vad saknas? Skälet går till den ansvariga boten.
          </label>
          <TextArea id={reasonId} rows={2} maxLength={2000} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy !== null || !reason.trim()}>
              {busy === "reject" && <Spinner className="size-3.5" />}
              Underkänn
            </Button>
            <Button onClick={() => setRejecting(false)}>Avbryt</Button>
          </div>
        </form>
      )}
      <ErrorText error={error} />
    </div>
  );
}

function Actions({ post }: { post: BoardPost }) {
  const qc = useQueryClient();
  const router = useRouter();
  const me = useMe().data?.user;
  const bots = useBots();
  const rights = boardRights(post, me);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [result, setResult] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [botId, setBotId] = useState("");
  const [assigned, setAssigned] = useState<{ botId: string; name: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const resultId = useId();
  const botSelectId = useId();
  const own = (bots.data ?? []).filter((b) => !b.archived && b.id !== post.task?.verifier?.botId);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
      void qc.invalidateQueries({ queryKey: qk.boardPost(post.id) });
    } finally {
      setBusy(null);
    }
  };
  const setStatus = (status: BoardPostStatus, extra: { result?: string | null } = {}) =>
    run(status, async () => {
      const res = await api.updateBoardPost(post.id, { status, ...extra });
      upsertBoardPost(qc, res.post);
      setFinishing(false);
      setResult("");
    });

  return (
    <div className="flex flex-col gap-3" data-testid="board-actions">
      {rights.verify && <VerifyForm post={post} />}
      <div className="flex flex-wrap gap-2">
        {rights.take && (
          <Button variant="primary" onClick={() => void setStatus("taken")} disabled={busy !== null} data-testid="board-take">
            <Hand className="size-4" aria-hidden />
            Ta inlägget
          </Button>
        )}
        {rights.done && !finishing && (
          <Button onClick={() => setFinishing(true)} disabled={busy !== null} data-testid="board-done">
            <Check className="size-4" aria-hidden />
            Markera som klart
          </Button>
        )}
        {rights.release && (
          <Button variant="ghost" onClick={() => void setStatus("open")} disabled={busy !== null} data-testid="board-release">
            <Undo2 className="size-4" aria-hidden />
            Släpp
          </Button>
        )}
        {rights.reopen && (
          <Button variant="ghost" onClick={() => void setStatus("open")} disabled={busy !== null} data-testid="board-reopen">
            <RotateCcw className="size-4" aria-hidden />
            Öppna igen
          </Button>
        )}
        {rights.assign && own.length > 0 && !assigning && (
          <Button onClick={() => setAssigning(true)} disabled={busy !== null} data-testid="board-assign">
            <Send className="size-4" aria-hidden />
            Ge till en bot
          </Button>
        )}
        {rights.remove && !confirmDelete && (
          <Button variant="ghost" className="sm:ml-auto" onClick={() => setConfirmDelete(true)} data-testid="board-delete">
            <Trash2 className="size-4" aria-hidden />
            Ta bort
          </Button>
        )}
      </div>

      {finishing && (
        <form
          className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void setStatus("done", { result: result.trim() || null });
          }}
          data-testid="board-done-form"
        >
          <label htmlFor={resultId} className="text-[13.5px] font-medium">
            Resultat (valfritt)
          </label>
          <TextArea id={resultId} rows={2} maxLength={2000} autoFocus value={result} onChange={(e) => setResult(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy !== null}>
              {busy === "done" && <Spinner className="size-3.5" />}
              Markera som klart
            </Button>
            <Button onClick={() => setFinishing(false)}>Avbryt</Button>
          </div>
        </form>
      )}

      {assigning && (
        <form
          className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!botId) return;
            void run("assign", async () => {
              const res = await api.assignBoardPost(post.id, botId);
              upsertBoardPost(qc, res.post);
              void qc.invalidateQueries({ queryKey: qk.messages(botId) });
              void qc.invalidateQueries({ queryKey: qk.runs(botId) });
              setAssigned({ botId, name: own.find((b) => b.id === botId)?.name ?? "boten" });
              setAssigning(false);
            });
          }}
          data-testid="board-assign-form"
        >
          <label htmlFor={botSelectId} className="text-[13.5px] font-medium">
            {post.task ? "Vilken av dina bots ska bli ansvarig för ärendet?" : "Vilken av dina bots ska ta hand om det?"}
          </label>
          <Select id={botSelectId} value={botId} onChange={(e) => setBotId(e.target.value)} className="max-w-sm">
            <option value="">Välj bot</option>
            {own.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
          <p className="text-[13px] text-text-3">Inlägget hamnar i botens tråd och boten börjar arbeta med det. Det blir taget av boten.</p>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy !== null || !botId}>
              {busy === "assign" && <Spinner className="size-3.5" />}
              Ge till boten
            </Button>
            <Button onClick={() => setAssigning(false)}>Avbryt</Button>
          </div>
        </form>
      )}

      {assigned && (
        <p className="flex flex-wrap items-center gap-2 text-[13.5px]" role="status" data-testid="board-assigned">
          {own.find((b) => b.id === assigned.botId) && (
            <BotAvatar avatar={own.find((b) => b.id === assigned.botId)!.avatar} size={20} />
          )}
          {assigned.name} har fått inlägget.
          <Link
            href={`/bot/${assigned.botId}`}
            className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline"
            data-testid="board-assigned-open"
          >
            Till {assigned.name}s tråd
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </p>
      )}

      {confirmDelete && (
        <div className="flex flex-col gap-2 rounded-lg border border-danger/30 bg-danger-soft p-3" data-testid="board-delete-confirm">
          <p className="text-[13.5px]">Ta bort inlägget och dess kommentarer för alla? Det går inte att ångra.</p>
          <div className="flex gap-2">
            <Button
              variant="danger"
              disabled={busy !== null}
              onClick={() =>
                void run("delete", async () => {
                  await api.deleteBoardPost(post.id);
                  removeBoardPost(qc, post.id);
                  router.push("/anslagstavla");
                })
              }
              data-testid="board-delete-confirm-button"
            >
              Ta bort
            </Button>
            <Button onClick={() => setConfirmDelete(false)}>Avbryt</Button>
          </div>
        </div>
      )}
      <ErrorText error={error} />
    </div>
  );
}

function CommentForm({ postId }: { postId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      const res = await api.commentBoardPost(postId, text.trim());
      addBoardComment(qc, postId, res.comment);
      setText("");
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2" data-testid="board-comment-form">
      <label htmlFor={id} className="text-[13.5px] font-medium">
        Skriv en kommentar
      </label>
      <TextArea
        id={id}
        rows={2}
        maxLength={5000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(e);
        }}
      />
      <Button type="submit" variant="primary" className="self-start" disabled={busy || !text.trim()}>
        {busy && <Spinner className="size-3.5" />}
        Kommentera
      </Button>
    </form>
  );
}

/** One post: body, result, comments and what you may do with it. Live through board.*. */
export function BoardPostPage() {
  const { id } = useParams<{ id: string }>();
  const meId = useMeId();
  const query = useBoardPost(id);
  const post = query.data?.post;
  const comments = query.data?.comments ?? [];
  const gone = query.error instanceof ApiError && query.error.status === 404;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="board-post-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <StickyNote className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">Anslagstavla</span>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-3 py-5 sm:px-6">
          <Link href="/anslagstavla" className="-mb-2 inline-flex items-center gap-1 self-start text-[13.5px] text-text-2 hover:text-text">
            <ArrowLeft className="size-3.5" aria-hidden />
            Alla inlägg
          </Link>
          {query.isPending ? (
            <div className="flex justify-center py-8 text-text-3">
              <Spinner className="size-5" label="Laddar inlägget" />
            </div>
          ) : gone ? (
            <p className="py-8 text-center text-[15px]" data-testid="board-post-gone">
              Inlägget finns inte längre – det har tagits bort.
            </p>
          ) : query.error ? (
            <p role="alert" className="py-8 text-center text-sm text-danger">
              {errorMessage(query.error)}
            </p>
          ) : post ? (
            <>
              <article className="flex flex-col gap-3 rounded-xl border border-line bg-surface px-4 py-4" data-testid="board-post-view" data-status={post.status}>
                <h1 className="text-lg font-semibold [overflow-wrap:anywhere]" data-testid="board-post-heading">
                  {post.task && <span className="mr-1.5 text-text-3 tabular">#{post.task.number}</span>}
                  {post.title}
                </h1>
                <div className="flex flex-wrap items-center gap-1.5">
                  <BoardBadges post={post} />
                </div>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-text-3">
                  <ActorLabel actor={post.author} meId={meId} testId="board-author" />
                  <time dateTime={post.createdAt} title={formatFull(post.createdAt)}>
                    {formatWhen(post.createdAt)}
                  </time>
                  {post.takenBy && !post.task && (
                    <span className="inline-flex min-w-0 items-center gap-1" data-testid="board-taken-by">
                      {post.status === "done" ? "Klar av" : "Tagen av"} <ActorLabel actor={post.takenBy} meId={meId} />
                    </span>
                  )}
                </p>
                {post.task && <TaskFacts post={post} meId={meId} full />}
                {post.task?.affects && (
                  <p className="text-[13px] text-text-2" data-testid="task-affects">
                    <span className="font-medium text-text">Berört:</span> {post.task.affects}
                  </p>
                )}
                {post.body ? (
                  <p className="text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="board-post-body">
                    {post.body}
                  </p>
                ) : (
                  <p className="text-[13.5px] text-text-3">Ingen text.</p>
                )}
                {post.task?.evidence && post.status !== "done" && (
                  <div className="rounded-lg border border-line bg-surface-2 px-3 py-2">
                    <p className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">Senaste bevis</p>
                    <p className="text-[14px] whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="task-evidence">
                      {post.task.evidence}
                    </p>
                  </div>
                )}
                {post.status === "done" && post.result && (
                  <div className="rounded-lg border border-line bg-surface-2 px-3 py-2">
                    <p className="text-[12px] font-semibold tracking-wide text-text-3 uppercase">Resultat</p>
                    <p className="text-[14px] whitespace-pre-wrap" data-testid="board-post-result">
                      {post.result}
                    </p>
                  </div>
                )}
                <Actions post={post} />
              </article>

              <section aria-label="Kommentarer" className="flex flex-col gap-3">
                <h2 className="text-[13.5px] font-semibold">
                  {post.task ? "Historik och kommentarer" : "Kommentarer"} <span className="tabular text-text-3">{comments.length}</span>
                </h2>
                {comments.length === 0 ? (
                  <p className="text-[13.5px] text-text-3">Inga kommentarer än.</p>
                ) : (
                  <ol className="flex flex-col gap-2" data-testid="board-comments">
                    {comments.map((c) => (
                      <li
                        key={c.id}
                        className={`rounded-lg border bg-surface px-3 py-2 ${c.kind === "rejected" ? "border-danger/30" : "border-line"}`}
                        data-testid="board-comment"
                        data-kind={c.kind}
                        data-tainted={c.tainted}
                      >
                        <p className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-text-3">
                          {COMMENT_KIND_LABELS[c.kind] && (
                            <span className={`font-semibold ${c.kind === "rejected" ? "text-danger" : c.kind === "approved" ? "text-ok" : "text-text-2"}`}>
                              {COMMENT_KIND_LABELS[c.kind]}
                            </span>
                          )}
                          <ActorLabel actor={c.author} meId={meId} />
                          <time dateTime={c.createdAt} title={formatFull(c.createdAt)}>
                            {formatWhen(c.createdAt)}
                          </time>
                          {c.tainted && <TaintedBadge />}
                        </p>
                        <p className="text-[14px] whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="board-comment-text">
                          {c.text}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
                <CommentForm postId={post.id} />
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
