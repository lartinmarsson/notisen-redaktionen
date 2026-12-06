"use client";

import type { SkillFields } from "@redaktionen/shared";
import { useSyncExternalStore } from "react";

/**
 * Which skill sheet is open, from anywhere (the Kunskap tab, "Spara som färdighet" on a run, a
 * routine's row): one sheet in the app shell.
 */
export type SkillSheet =
  | { mode: "view"; botId: string; skillId: string }
  | { mode: "edit"; botId: string; skillId: string | null; draft: SkillFields; group: string | null; fromRun: boolean };

let state: SkillSheet | null = null;
const listeners = new Set<() => void>();

export function openSkillSheet(next: SkillSheet | null): void {
  state = next;
  for (const l of listeners) l();
}

export function useSkillSheet(): SkillSheet | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => null,
  );
}

export const EMPTY_SKILL: SkillFields = { name: "", description: "", steps: [""], requirements: [], askTools: [] };
