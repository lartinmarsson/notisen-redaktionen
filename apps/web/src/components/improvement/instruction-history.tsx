"use client";

import type { Bot, InstructionVersion } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, History } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { useInstructionVersions } from "@/lib/improvement-queries";
import { qk, refresh, upsertBot } from "@/lib/queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { SideSheet } from "../ui/side-sheet";
import { Spinner } from "../ui/spinner";
import { TextDiff } from "./text-diff";

/** Who made a version, in words: you, a förslag you accepted, or an undo. */
function whoText(v: InstructionVersion): string {
  switch (v.change) {
    case "created":
      return v.authorType === "system" ? "Fanns innan historiken" : "Du skrev första versionen";
    case "updated":
      return "Du ändrade";
    case "restored":
      return v.restoredFrom ? `Du återställde v${v.restoredFrom}` : "Du återställde";
    case "proposal":
      return "Ett förslag du godtog";
    case "undo":
      return v.restoredFrom ? `Du ångrade ett förslag (tillbaka till v${v.restoredFrom})` : "Du ångrade ett förslag";
  }
}

/** Översikt → Instruktioner → Historik: every version, what changed against the one before, Återställ. */
export function InstructionHistory({ bot, open, onOpenChange }: { bot: Bot; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Instruktionernas historik"
      subtitle={bot.name}
      icon={<History className="size-4 text-text-2" aria-hidden />}
      testId="instruction-history"
    >
      {open && <Versions bot={bot} />}
    </SideSheet>
  );
}

function Versions({ bot }: { bot: Bot }) {
  const qc = useQueryClient();
  const versions = useInstructionVersions(bot.id, true);
  const [openVersion, setOpenVersion] = useState<number | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A change made elsewhere (the profile form, an accepted förslag) adds a version.
  useEffect(() => {
    void refresh(qc, { queryKey: qk.instructionVersions(bot.id) });
  }, [qc, bot.id, bot.instructions]);

  if (versions.isPending) return <Spinner className="size-4 text-text-3" label="Laddar versionerna" />;
  if (versions.error) return <ErrorText error={errorMessage(versions.error)} />;
  const list = versions.data;
  if (list.length === 0) return <p className="text-[13.5px] text-text-3">Instruktionerna har inte ändrats än.</p>;

  const restore = async (version: number) => {
    setBusy(version);
    setError(null);
    try {
      const res = await api.restoreInstructions(bot.id, version);
      upsertBot(qc, res.bot);
      void refresh(qc, { queryKey: qk.instructionVersions(bot.id) });
      setOpenVersion(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-text-3">Öppna en version för att se vad som ändrades mot den före. Återställ gör den till en ny version.</p>
      <ErrorText error={error} />
      <ol className="divide-y divide-line rounded-lg border border-line" data-testid="instruction-versions">
        {list.map((v, i) => {
          const previous = list[i + 1];
          const current = i === 0;
          const expanded = openVersion === v.version;
          return (
            <li key={v.version} data-testid="instruction-version" data-version={v.version} data-change={v.change}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpenVersion(expanded ? null : v.version)}
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-[13.5px] hover:bg-surface-2"
                data-testid="instruction-version-toggle"
              >
                <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${expanded ? "rotate-90" : ""}`} aria-hidden />
                <span className="tabular w-8 shrink-0 font-medium">v{v.version}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate" data-testid="instruction-version-who">
                    {whoText(v)}
                  </span>
                  <span className="block truncate text-[12.5px] text-text-3" title={formatFull(v.createdAt)}>
                    {formatWhen(v.createdAt)}
                  </span>
                </span>
                {current && <span className="shrink-0 text-[12.5px] text-text-3">Nuvarande</span>}
              </button>
              {expanded && (
                <div className="flex flex-col gap-2 px-3 pb-3">
                  <TextDiff before={previous?.instructions ?? ""} after={v.instructions ?? ""} testId="instruction-version-diff" />
                  {!current && (
                    <Button size="sm" className="self-start" disabled={busy !== null} onClick={() => void restore(v.version)} data-testid="instruction-restore">
                      {busy === v.version ? "Återställer …" : `Återställ v${v.version}`}
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
