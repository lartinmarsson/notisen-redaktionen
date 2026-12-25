"use client";

import type { Bot, Group, Message } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, Search, Settings2 } from "lucide-react";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { joinNames } from "@/lib/labels";
import { loadAroundIn, qk, upsertGroup, useBots, useGroupMessages, useGroups } from "@/lib/queries";
import { upsertMessageIn } from "@/lib/realtime-cache";
import { Composer, type ComposerHandle, type MentionOption } from "../chat/composer";
import type { Speaker } from "../chat/message-item";
import { ThreadSearch } from "../chat/thread-search";
import { Transcript, type TranscriptHandle } from "../chat/transcript";
import { useThreadTimeline } from "../chat/use-timeline";
import { MenuButton } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Button, IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";
import { GroupSettingsDialog } from "./group-settings-dialog";

const REMOVED_AVATAR = { kind: "initial", initial: "?", color: "#8a8780" } as const;

/** Opening the group (and new messages while it is open) marks it read. */
function useMarkGroupRead(group: Group) {
  const qc = useQueryClient();
  const id = group.id;
  const mark = useCallback(() => {
    if (document.visibilityState !== "visible" || (window.stringerBadge && !document.hasFocus())) return;
    api
      .markGroupRead(id)
      .then((res) => upsertGroup(qc, res.group))
      .catch(() => {
        // Best effort; the next group.updated corrects the count.
      });
  }, [qc, id]);
  useEffect(() => {
    mark();
    document.addEventListener("visibilitychange", mark);
    if (window.stringerBadge) window.addEventListener("focus", mark);
    return () => {
      document.removeEventListener("visibilitychange", mark);
      window.removeEventListener("focus", mark);
    };
  }, [mark]);
  useEffect(() => {
    if (group.unreadCount > 0) mark();
  }, [group.unreadCount, mark]);
}

function EmptyGroup({ group, bots }: { group: Group; bots: Bot[] }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-12 text-center" data-testid="empty-group-hint">
      <div className="flex -space-x-2">
        {group.members.map((m) => {
          const b = bots.find((x) => x.id === m.botId);
          return b ? <BotAvatar key={m.botId} avatar={b.avatar} size={36} className="ring-2 ring-bg" /> : null;
        })}
      </div>
      <h2 className="text-lg font-semibold">{group.name}</h2>
      <ul className="flex flex-col gap-1.5 text-left text-sm leading-relaxed text-text-2">
        <li>
          <span className="font-medium text-text">@Namn</span> ger en bot ordet; flera namn svarar i tur och ordning.
        </li>
        <li>
          <span className="font-medium text-text">@alla</span> låter alla svara, en i taget.
        </li>
        <li>Svarar du på en bots meddelande är det den boten som svarar.</li>
        <li>Annars väljer Stringer vem som passar bäst.</li>
      </ul>
    </div>
  );
}

function GroupHeader({
  group,
  bots,
  searchOpen,
  onToggleSearch,
  onOpenSettings,
}: {
  group: Group;
  bots: Bot[];
  searchOpen: boolean;
  onToggleSearch: () => void;
  onOpenSettings: () => void;
}) {
  const name = (id: string) => group.members.find((m) => m.botId === id)?.name ?? "en bot";
  const speaking = group.activeBotId ? name(group.activeBotId) : null;
  const queued = group.queuedBotIds.map(name);
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line px-2 sm:px-3">
      <MenuButton />
      <button
        type="button"
        onClick={onOpenSettings}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left hover:bg-surface-2"
        aria-label={`${group.name}: gruppens inställningar`}
      >
        <span className="flex shrink-0 -space-x-2" aria-hidden>
          {group.members.slice(0, 4).map((m) => {
            const b = bots.find((x) => x.id === m.botId);
            return b ? <BotAvatar key={m.botId} avatar={b.avatar} size={26} className="ring-2 ring-bg" /> : null;
          })}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-[15px] font-semibold" data-testid="group-title">
              {group.name}
            </span>
            {group.archived && <span className="text-xs text-text-3">Arkiverad</span>}
          </span>
          <span className="block truncate text-xs text-text-3" data-testid="group-status" aria-live="polite">
            {speaking ? (
              <span className="text-accent-text">
                {speaking} svarar
                {queued.length > 0 && <span data-testid="group-queue"> · sedan {joinNames(queued)}</span>}
              </span>
            ) : queued.length > 0 ? (
              <span data-testid="group-queue">På tur: {joinNames(queued)}</span>
            ) : (
              joinNames(group.members.map((m) => m.name))
            )}
          </span>
        </span>
      </button>
      <IconButton label="Sök i gruppen" aria-pressed={searchOpen} onClick={onToggleSearch} data-testid="search-toggle">
        <Search className="size-4.5" aria-hidden />
      </IconButton>
      <IconButton label="Gruppens inställningar" onClick={onOpenSettings} data-testid="group-settings-button">
        <Settings2 className="size-4.5" aria-hidden />
      </IconButton>
    </header>
  );
}

function GroupChat({ group }: { group: Group }) {
  const qc = useQueryClient();
  const toast = useToast();
  const bots = useBots();
  const own = bots.data ?? [];
  const messagesQuery = useGroupMessages(group.id);
  const { items, messages } = useThreadTimeline(messagesQuery);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const transcript = useRef<TranscriptHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  // Stable across renders: it is a prop of every message row (memo), and a dependency below.
  const key = useMemo(() => qk.groupMessages(group.id), [group.id]);
  const { fetchNextPage, fetchPreviousPage, hasNextPage, hasPreviousPage, isFetchingNextPage, isFetchingPreviousPage } = messagesQuery;

  useMarkGroupRead(group);

  // Names of members, and of bots that have left but still have messages here.
  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of own) map.set(b.id, b.name);
    for (const m of group.members) map.set(m.botId, m.name);
    return map;
  }, [own, group.members]);

  // The same Speaker object for the same bot on every render, so memoized message rows stay put.
  const removedSpeakers = useMemo(() => new Map<string, Speaker>(), [names]);
  const speakerFor = useCallback(
    (m: Message): Speaker => {
      const b = own.find((x) => x.id === m.senderBotId);
      if (b) return b;
      const id = m.senderBotId ?? "okand";
      let s = removedSpeakers.get(id);
      if (!s) {
        s = { id, name: (m.senderBotId && names.get(m.senderBotId)) || "Borttagen bot", avatar: REMOVED_AVATAR };
        removedSpeakers.set(id, s);
      }
      return s;
    },
    [own, names, removedSpeakers],
  );

  const mentions = useMemo<MentionOption[]>(
    () => [
      ...group.members.map((m) => ({ id: m.botId, name: m.name, hint: own.find((b) => b.id === m.botId)?.label ?? undefined })),
      { id: "alla", name: "alla", hint: "alla i gruppen, en i taget" },
    ],
    [group.members, own],
  );

  const working = group.activeRunId !== null || group.queuedBotIds.length > 0;
  // The member answering right now gets a typing bubble; what it does on the way is under its answer's Visa info.
  const activeRunId = group.activeRunId;
  const activeRunIds = useMemo(() => (activeRunId ? new Set([activeRunId]) : undefined), [activeRunId]);
  const activeBot = group.activeBotId ? own.find((b) => b.id === group.activeBotId) : undefined;
  const typing = useMemo(() => (activeBot ? { bot: activeBot } : null), [activeBot]);

  const onSend = useCallback(
    async (text: string, _tier: unknown, _files: string[], important: boolean) => {
      setSendError(null);
      try {
        const res = await api.sendGroupMessage(group.id, {
          text,
          ...(replyTo ? { replyToId: replyTo.id } : {}),
          ...(important ? { important: true } : {}),
        });
        setReplyTo(null);
        upsertGroup(qc, res.group);
        transcript.current?.scrollToBottom();
        if (hasNextPage) void qc.resetQueries({ queryKey: key, exact: true });
        else upsertMessageIn(qc, key, res.message);
        return true;
      } catch (err) {
        setSendError(errorMessage(err));
        return false;
      }
    },
    [group.id, replyTo, qc, key, hasNextPage],
  );

  const onStop = useCallback(async () => {
    setStopping(true);
    try {
      const res = await api.stopGroup(group.id);
      upsertGroup(qc, res.group);
    } catch (err) {
      toast.error(err);
    } finally {
      setStopping(false);
    }
  }, [group.id, qc, toast]);

  const loadOlder = useCallback(() => {
    if (hasPreviousPage && !isFetchingPreviousPage) void fetchPreviousPage();
  }, [fetchPreviousPage, hasPreviousPage, isFetchingPreviousPage]);
  const loadNewer = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  const showLatest = useCallback(() => {
    transcript.current?.scrollToBottom();
    void qc.resetQueries({ queryKey: key, exact: true });
  }, [qc, key]);

  const jumpTo = useCallback(
    async (id: string) => {
      setSearchOpen(false);
      try {
        await loadAroundIn(qc, key, id, (around) => api.groupMessages(group.id, { around }));
      } catch (err) {
        toast.error(err);
        return;
      }
      for (let i = 0; i < 20; i++) {
        if (transcript.current?.scrollToMessage(id)) {
          setHighlightId(id);
          setTimeout(() => setHighlightId((h) => (h === id ? null : h)), 2500);
          return;
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      toast.info("Meddelandet kunde inte visas.");
    },
    [qc, key, group.id, toast],
  );

  const onJump = useCallback((id: string) => void jumpTo(id), [jumpTo]);

  const onReply = useCallback((m: Message) => {
    setReplyTo(m);
    composer.current?.focus();
  }, []);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={`Gruppen ${group.name}`} data-testid="group-view" data-group-id={group.id}>
      <GroupHeader
        group={group}
        bots={own}
        searchOpen={searchOpen}
        onToggleSearch={() => setSearchOpen(!searchOpen)}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      {searchOpen && (
        <ThreadSearch
          groupId={group.id}
          botName={group.name}
          nameOf={(m) => speakerFor(m).name}
          onPick={onJump}
          onClose={() => setSearchOpen(false)}
        />
      )}
      <Transcript
        ref={transcript}
        label={`Gruppen ${group.name}`}
        speakerFor={speakerFor}
        empty={<EmptyGroup group={group} bots={own} />}
        groupNames={names}
        threadKey={key}
        items={items}
        messages={messages}
        loading={messagesQuery.isPending}
        error={messagesQuery.error ? errorMessage(messagesQuery.error) : null}
        hasOlder={hasPreviousPage}
        loadingOlder={isFetchingPreviousPage}
        onLoadOlder={loadOlder}
        hasNewer={hasNextPage}
        loadingNewer={isFetchingNextPage}
        onLoadNewer={loadNewer}
        onShowLatest={showLatest}
        highlightId={highlightId}
        onReply={onReply}
        onJump={onJump}
        foldSteps
        activeRunIds={activeRunIds}
        typing={typing}
      />
      {group.archived ? (
        <div className="shrink-0 border-t border-line px-3 py-3 text-center text-[13.5px] text-text-2 sm:px-6" data-testid="group-archived-note">
          <Archive className="mr-1 inline size-4 align-[-3px]" aria-hidden />
          Gruppen är arkiverad och tar inte emot meddelanden.{" "}
          <Button size="sm" className="ml-1" onClick={() => setSettingsOpen(true)}>
            Inställningar
          </Button>
        </div>
      ) : (
        <Composer
          ref={composer}
          key={group.id}
          draftKey={`group:${group.id}`}
          targetName={group.name}
          placeholder="Skriv till gruppen – @ för att nämna en bot …"
          mentions={mentions}
          stopLabel="Stoppa turen och töm kön"
          importantChoice
          working={working}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSend={onSend}
          onStop={() => void onStop()}
          stopping={stopping}
          error={sendError}
        />
      )}
      {settingsOpen && <GroupSettingsDialog group={group} onClose={() => setSettingsOpen(false)} />}
    </section>
  );
}

/** /grupp/[id]: one person and 2–6 of their bots in one thread. Only the owner can see it. */
export function GroupPage() {
  const { id } = useParams<{ id: string }>();
  const groups = useGroups();
  const group = groups.data?.find((g) => g.id === id);
  if (groups.isPending) {
    return (
      <div className="flex flex-1 items-center justify-center text-text-3">
        <Spinner className="size-5" label="Laddar gruppen" />
      </div>
    );
  }
  if (!group) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-14 items-center border-b border-line px-2">
          <MenuButton />
        </div>
        <p className="py-16 text-center text-[15px]" data-testid="group-missing">
          {groups.error ? errorMessage(groups.error) : "Gruppen finns inte, eller så får du inte se den."}
        </p>
      </div>
    );
  }
  return <GroupChat key={group.id} group={group} />;
}
