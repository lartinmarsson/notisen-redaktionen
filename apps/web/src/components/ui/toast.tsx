"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { errorMessage } from "@/lib/api";

type Toast = { id: number; text: string; tone: "error" | "info" };
type ToastApi = { error: (err: unknown) => void; info: (text: string) => void };

const ToastContext = createContext<ToastApi | null>(null);

/**
 * Errors from actions that have no natural place in the layout (menu actions, toggles)
 * appear here, in Swedish, as the hub phrased them. Forms show their errors inline instead.
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast["tone"]) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "error" ? 8000 : 4000);
  }, []);
  const value = useMemo<ToastApi>(
    () => ({ error: (err) => push(errorMessage(err), "error"), info: (text) => push(text, "info") }),
    [push],
  );
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex flex-col items-center gap-2 px-4"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            className={`pointer-events-auto flex max-w-md items-start gap-3 rounded-lg border px-4 py-2.5 text-sm shadow-pop ${
              t.tone === "error"
                ? "border-danger/40 bg-danger-soft text-text"
                : "border-line bg-surface text-text"
            }`}
          >
            <span className="flex-1">{t.text}</span>
            <button
              type="button"
              aria-label="Stäng meddelandet"
              className="-mr-1 rounded px-1 text-text-3 hover:text-text"
              onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast outside ToastProvider");
  return ctx;
}
