"use client";

import type { Message } from "@redaktionen/shared";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { excerpt, formatWhen } from "@/lib/format";
import { IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const who = (m: Message, botName: (m: Message) => string) =>
  m.senderType === "user" ? "Du" : m.senderType === "bot" ? botName(m) : "System";

/**
 * Full-text search in a thread (Swedish stemming on the hub): a bot's DM by default, or a
 * group's thread when `groupId` is given (then `nameOf` names each speaking bot).
 */
export function ThreadSearch({
  botId,
  botName,
  groupId,
  nameOf,
  onPick,
  onClose,
}: {
  botId?: string;
  botName: string;
  groupId?: string;
  nameOf?: (m: Message) => string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 250);
  const results = useQuery({
    queryKey: ["search", groupId ? `group:${groupId}` : botId, query],
    queryFn: () => (groupId ? api.searchGroupMessages(groupId, query) : api.searchMessages(botId!, query)),
    enabled: query.length > 0,
    staleTime: 10_000,
  });

  return (
    <div className="relative shrink-0 border-b border-line bg-surface px-3 py-2 sm:px-4" role="search">
      <div className="mx-auto flex max-w-3xl items-center gap-2">
        <input
          autoFocus
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onClose()}
          placeholder={`Sök i tråden med ${botName} …`}
          aria-label="Sök i tråden"
          className="h-8 flex-1 rounded-lg border border-line-strong bg-surface px-3 text-sm focus:border-accent focus:outline-none"
          data-testid="search-input"
        />
        <IconButton size="sm" label="Stäng sökningen" onClick={onClose}>
          <X className="size-4" aria-hidden />
        </IconButton>
      </div>
      {query && (
        <div className="absolute inset-x-0 top-full z-20 mx-auto max-w-3xl px-3 sm:px-4">
          <div className="scroll-thin mt-1 max-h-80 overflow-y-auto rounded-lg border border-line bg-surface shadow-pop">
            {results.isPending ? (
              <div className="flex justify-center p-4 text-text-3">
                <Spinner label="Söker" />
              </div>
            ) : results.error ? (
              <p role="alert" className="p-3 text-sm text-danger">
                {errorMessage(results.error)}
              </p>
            ) : results.data.messages.length === 0 ? (
              <p className="p-3 text-sm text-text-3">Inga träffar.</p>
            ) : (
              <ul className="divide-y divide-line" aria-label="Sökträffar">
                {results.data.messages.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => onPick(m.id)}
                      className="flex w-full flex-col gap-0.5 px-3 py-2 text-left hover:bg-surface-2"
                      data-testid="search-result"
                    >
                      <span className="text-[11.5px] text-text-3">
                        {who(m, nameOf ?? (() => botName))} · {formatWhen(m.createdAt)}
                      </span>
                      <span className="text-[13px]">{excerpt(m.text, 180)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
