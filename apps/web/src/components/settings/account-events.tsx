"use client";

import type { ActivityEvent, AdminUser } from "@redaktionen/shared";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { ACCOUNT_EVENT_LABELS, loginRefusalLabel } from "@/lib/labels";
import { qk } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { Spinner } from "../ui/spinner";

const ACCOUNT_TYPES = new Set<string>(Object.keys(ACCOUNT_EVENT_LABELS));

const FIELD_LABELS: Record<string, string> = { name: "namn", role: "roll", email: "e-post" };

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** One line of detail under an account event: who, why, what changed. */
function detail(e: ActivityEvent, nameOf: (id: string | null) => string | null): string | null {
  const p = e.payload;
  const target = nameOf(e.objectId);
  const actor = e.actorType === "user" ? nameOf(e.actorId) : null;
  const by = actor ? ` av ${actor}` : str(p.via) === "cli" ? " från kommandoraden" : "";
  switch (e.type) {
    case "auth.login_refused": {
      const email = str(p.email);
      return `Orsak: ${loginRefusalLabel(str(p.reason) ?? "")}${email ? ` · ${email}` : ""}`;
    }
    case "user.created":
      return str(p.via) === "allowed_domain"
        ? `${target ?? "En person"} loggade in första gången med en tillåten domän (${str(p.domain) ?? ""})`
        : `${target ?? "En person"}${by}`;
    case "user.updated": {
      const fields = Array.isArray(p.fields) ? p.fields.filter((f): f is string => typeof f === "string") : [];
      const what = fields.map((f) => FIELD_LABELS[f] ?? f).join(", ");
      return `${target ?? "En person"}${what ? `: ${what}` : ""}${by}`;
    }
    case "user.deactivated": {
      const sessions = typeof p.sessionsEnded === "number" ? p.sessionsEnded : null;
      const ended = sessions === null ? "" : sessions === 1 ? " · 1 session avslutades" : ` · ${sessions} sessioner avslutades`;
      return `${target ?? "En person"}${by}${ended}`;
    }
    case "user.reactivated":
      return `${target ?? "En person"}${by}`;
    default:
      return null;
  }
}

/**
 * Personer → Händelser: refused sign-ins and changes to people, from the admin log. The hub has no
 * type filter on /admin/events, so pages of the whole log are read and filtered here.
 */
export function AccountEvents({ people }: { people: AdminUser[] }) {
  const events = useInfiniteQuery({
    queryKey: qk.admin.events,
    queryFn: ({ pageParam }) => api.admin.events(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const nameOf = (id: string | null) => (id ? (people.find((u) => u.id === id)?.name ?? null) : null);

  const shown = (events.data?.pages ?? []).flatMap((p) => p.events).filter((e) => ACCOUNT_TYPES.has(e.type));
  const read = (events.data?.pages ?? []).reduce((n, p) => n + p.events.length, 0);

  return (
    <section className="flex flex-col gap-2" aria-labelledby="people-events-title" data-testid="people-events">
      <h3 id="people-events-title" className="text-[14px] font-semibold">
        Händelser
      </h3>
      <p className="text-[12.5px] text-text-3">Nekade inloggningar och ändringar av personer, nyast först.</p>
      {events.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : events.error ? (
        <ErrorText error={errorMessage(events.error)} />
      ) : (
        <>
          {shown.length === 0 ? (
            <p className="text-[13px] text-text-3">Inga sådana händelser bland de {read} senaste i loggen.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
              {shown.map((e) => {
                const line = detail(e, nameOf);
                return (
                  <li key={e.id} className="flex items-start gap-3 px-4 py-2.5" data-testid="people-event" data-type={e.type}>
                    <span className="min-w-0 flex-1">
                      <span className={`block font-medium ${e.type === "auth.login_refused" ? "text-danger" : ""}`}>
                        {ACCOUNT_EVENT_LABELS[e.type as keyof typeof ACCOUNT_EVENT_LABELS]}
                      </span>
                      {line && <span className="block break-words text-xs text-text-3">{line}</span>}
                    </span>
                    <time dateTime={e.createdAt} title={formatFull(e.createdAt)} className="shrink-0 text-xs text-text-3 tabular-nums">
                      {formatWhen(e.createdAt)}
                    </time>
                  </li>
                );
              })}
            </ul>
          )}
          {events.hasNextPage && (
            <div>
              <Button size="sm" variant="ghost" onClick={() => void events.fetchNextPage()} disabled={events.isFetchingNextPage}>
                {events.isFetchingNextPage && <Spinner />}
                Visa äldre
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
