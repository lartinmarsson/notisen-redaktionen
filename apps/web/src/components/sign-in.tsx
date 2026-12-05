"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, useDevUsers, useMe } from "@/lib/queries";
import { ErrorText } from "./ui/field";
import { Spinner } from "./ui/spinner";

/** AUTH_MODE=dev: pick who you are. */
export function SignIn() {
  const qc = useQueryClient();
  const router = useRouter();
  const me = useMe();
  const users = useDevUsers();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (me.data) router.replace("/");
  }, [me.data, router]);

  const signIn = async (userId: string) => {
    setBusy(userId);
    setError(null);
    try {
      const res = await api.devLogin(userId);
      qc.clear();
      qc.setQueryData(qk.me, res);
      router.replace("/");
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight">Redaktionen</h1>
        <p className="mt-1 text-sm text-text-2">Utvecklingsläge: välj vem du är.</p>
        <div className="mt-6 overflow-hidden rounded-xl border border-line bg-surface">
          {users.isPending ? (
            <div className="flex justify-center p-6 text-text-3">
              <Spinner label="Laddar användare" />
            </div>
          ) : users.error ? (
            <p role="alert" className="p-4 text-sm text-danger">
              {errorMessage(users.error)}
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {users.data.users.map((u) => (
                <li key={u.id}>
                  <button
                    type="button"
                    onClick={() => void signIn(u.id)}
                    disabled={busy !== null}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2 disabled:opacity-60"
                    data-testid={`dev-user-${u.name}`}
                  >
                    <span className="inline-flex size-9 items-center justify-center rounded-full bg-surface-3 text-sm font-semibold">
                      {u.name.slice(0, 1)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-medium">{u.name}</span>
                      <span className="block truncate text-xs text-text-3">
                        {u.email}
                        {u.role === "admin" ? " · admin" : ""}
                      </span>
                    </span>
                    {busy === u.id ? <Spinner /> : <ArrowRight className="size-4 text-text-3" aria-hidden />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="mt-3">
          <ErrorText error={error} />
        </div>
      </div>
    </main>
  );
}
