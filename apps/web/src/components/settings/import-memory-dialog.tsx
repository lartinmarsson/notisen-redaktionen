"use client";

import type { ImportMemoryResponse } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, TextArea } from "../ui/field";

/**
 * Sent to the other assistant. In English: assistants answer that best, and their answer may be in any language.
 * The hub's parser (apps/hub/src/services/memory-import.ts) reads the format asked for here, and looser ones.
 */
export const MEMORY_EXPORT_PROMPT = `I'm moving to a different AI assistant and want to bring along what you know about me. Please list everything you have stored or learned about me: saved memories, custom instructions, and facts from our earlier conversations. Quote saved entries word for word where you can, and don't summarize or leave anything out.

Group the entries under these headers, in this order:
## Instructions: how I want you to answer (tone, format, language, things to avoid)
## Identity: name, where I live, languages, family, interests
## Work: roles, companies, skills
## Projects: one line per project with what it is, its status and key decisions
## Other preferences: anything else

Write one entry per line, in the form
[YYYY-MM-DD] - entry
using the date the information was saved or came up. If you don't know the date, write
[unknown] - entry

Put the whole list in one single code block so I can copy it in one go. After the code block, tell me whether there is anything you know about me that is not in the list.`;

function resultText(r: ImportMemoryResponse): string {
  const added = r.added === 1 ? "1 anteckning lades till i minnet" : `${r.added} anteckningar lades till i minnet`;
  const over = r.overLimit > 0 ? ` ${r.overLimit} rader togs inte med, eftersom en import tar högst 300. Klistra in resten i en ny import.` : "";
  return `${added} (${r.duplicates} fanns redan).${over}`;
}

export function ImportMemoryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportMemoryResponse | null>(null);

  const close = (o: boolean) => {
    if (!o) {
      setText("");
      setError(null);
      setResult(null);
      setCopied(false);
    }
    onOpenChange(o);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.importMemory(text);
      setResult(r);
      setText("");
      await qc.invalidateQueries({ queryKey: ["memory"] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close} title="Importera minne från en annan AI-assistent" width="max-w-xl">
      <div className="flex flex-col gap-5" data-testid="import-memory">
        <section className="flex flex-col gap-2">
          <h3 className="text-[13.5px] font-semibold">1. Kopiera den här texten till en chatt med din andra AI-assistent</h3>
          <TextArea
            readOnly
            rows={8}
            value={MEMORY_EXPORT_PROMPT}
            className="font-mono text-xs"
            aria-label="Text att kopiera till den andra AI-assistenten"
            onFocus={(e) => e.currentTarget.select()}
          />
          <div>
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(MEMORY_EXPORT_PROMPT)
                  .then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  })
                  .catch(() => undefined);
              }}
            >
              {copied ? "Kopierad" : "Kopiera"}
            </Button>
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-[13.5px] font-semibold">2. Klistra in svaret här</h3>
          {result ? (
            <p role="status" className="text-[13px] text-text-2" data-testid="import-memory-result">
              {resultText(result)}
            </p>
          ) : (
            <TextArea
              rows={8}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-label="Svaret från den andra AI-assistenten"
              placeholder="[2025-03-14] - …"
            />
          )}
          <ErrorText error={error} />
          <div className="flex justify-end gap-2">
            {result ? (
              <Button variant="primary" onClick={() => close(false)}>
                Stäng
              </Button>
            ) : (
              <>
                <Button onClick={() => close(false)}>Avbryt</Button>
                <Button variant="primary" disabled={busy || !text.trim()} onClick={() => void submit()}>
                  Lägg till i minnet
                </Button>
              </>
            )}
          </div>
        </section>
      </div>
    </Dialog>
  );
}
