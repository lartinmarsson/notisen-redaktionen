"use client";

import { Mic, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Stage = "closed" | "loading" | "ready" | "permission" | "recording" | "transcribing" | "error";
type Session = { signal: AbortController; stream?: MediaStream; recorder?: MediaRecorder; timer?: number };

function release(session: Session) {
  window.clearInterval(session.timer);
  if (session.recorder?.state === "recording") session.recorder.stop();
  session.stream?.getTracks().forEach((track) => track.stop());
}

/** The recording stays in memory until the user finishes. A cancelled session cannot write into another draft. */
export function Dictation({ onText, disabled, busy }: {
  onText: (text: string) => void; disabled: boolean; busy: (v: boolean) => void;
}) {
  const active = useRef<Session | null>(null);
  const [stage, setStage] = useState<Stage>("closed");
  const [host, setHost] = useState("");
  const [language, setLanguage] = useState("sv");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const cancel = () => {
    const s = active.current;
    active.current = null;
    if (s) { s.signal.abort(); release(s); }
    setStage("closed");
    busy(false);
  };
  useEffect(() => {
    const stop = () => {
      const current = active.current;
      active.current = null;
      if (current) { current.signal.abort(); release(current); }
    };
    const away = () => { stop(); setStage("closed"); busy(false); };
    window.addEventListener("pagehide", away);
    return () => { window.removeEventListener("pagehide", away); stop(); };
  }, [busy]);

  const fail = (s: Session, message: string) => {
    if (active.current !== s) return;
    cancel();
    setError(message);
    setStage("error");
  };

  const open = async () => {
    const s: Session = { signal: new AbortController() };
    active.current = s;
    setStage("loading");
    try {
      const response = await fetch("/api/voice", { signal: s.signal.signal, cache: "no-store" });
      if (!response.ok) throw new Error();
      const config = await response.json() as { host: string | null };
      if (active.current !== s) return;
      if (!config.host) return fail(s, "Röstinmatning behöver aktiveras av administratören.");
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
        return fail(s, "Webbläsaren saknar stöd för inspelning. Prova en aktuell webbläsare med HTTPS.");
      setHost(config.host);
      setStage("ready");
    } catch { fail(s, "Kunde inte öppna röstinmatningen."); }
  };

  const record = async () => {
    const s = active.current;
    if (!s || stage !== "ready") return;
    busy(true);
    setStage("permission");
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((type) => MediaRecorder.isTypeSupported(type));
    if (!mime) return fail(s, "Inget kompatibelt ljudformat i webbläsaren.");
    try {
      s.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (active.current !== s) return release(s);
      const recorder = new MediaRecorder(s.stream, { mimeType: mime, audioBitsPerSecond: 64000 });
      s.recorder = recorder;
      const chunks: Blob[] = [];
      let bytes = 0;
      recorder.ondataavailable = (event) => {
        if (active.current !== s) return;
        bytes += event.data.size;
        if (bytes > 4 * 1024 * 1024) return fail(s, "Inspelningen blev för stor. Prova ett kortare meddelande.");
        chunks.push(event.data);
      };
      recorder.onerror = () => fail(s, "Inspelningen avbröts.");
      recorder.onstop = async () => {
        if (active.current !== s) return;
        release(s);
        if (!bytes) return fail(s, "Inget ljud spelades in.");
        setStage("transcribing");
        const format = mime.split(";")[0]!.slice(6);
        try {
          const res = await fetch(`/api/voice/transcribe?format=${format}&language=${language}`, {
            method: "POST", headers: { "content-type": "application/octet-stream" },
            body: new Blob(chunks), signal: s.signal.signal,
          });
          const payload = await res.json();
          if (active.current !== s) return;
          if (!res.ok || !payload.text) return fail(s, payload.error?.message ?? "Kunde inte tolka inspelningen.");
          onText(payload.text);
          cancel();
        } catch { fail(s, "Röstinmatningen misslyckades. Kontrollera anslutningen."); }
      };
      const start = Date.now();
      recorder.start(1000);
      setStage("recording");
      setElapsed(0);
      s.timer = window.setInterval(() => {
        const seconds = Math.floor((Date.now() - start) / 1000);
        setElapsed(seconds);
        if (seconds >= 120) release(s);
      }, 250);
    } catch { fail(s, "Kunde inte starta mikrofonen. Kontrollera webbläsarens behörigheter."); }
  };

  return <>
    <button type="button" aria-label="Diktera" title="Diktera" aria-expanded={stage !== "closed"} disabled={disabled}
      className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-text-2 hover:bg-surface-2 hover:text-text"
      onClick={() => stage === "closed" ? void open() : cancel()}><Mic className="size-4" aria-hidden /></button>
    {stage !== "closed" && <div className="absolute inset-x-0 bottom-full z-30 mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-3 text-[13px] shadow-pop"
      role="group" aria-label="Röstinmatning" onKeyDown={(e) => { if (e.key === "Escape") cancel(); }}>
      {stage === "ready" ? <>
        <p className="w-full break-words text-text-2">Högst 2 minuter. Ljudet skickas till {host} för transkribering när du avslutar. Granska texten innan du skickar.</p>
        <select aria-label="Språk för diktering" value={language} onChange={(e) => setLanguage(e.target.value)}
          className="rounded-lg border border-line bg-surface px-2 py-1.5">
          <option value="sv">Svenska</option><option value="en">English</option><option value="auto">Automatiskt</option>
        </select>
        <button type="button" className="rounded-lg bg-accent px-3 py-2 font-medium text-on-accent" disabled={disabled} onClick={() => void record()}>Spela in</button>
      </> : stage === "recording" ? <>
        <span className="size-2 rounded-full bg-danger" /><span className="tabular">Spelar in · {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}</span>
        <button type="button" onClick={() => { if (active.current) release(active.current); }}
          className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-2 text-on-accent"><Square className="size-3" />Klar</button>
      </> : <p className="min-w-0 flex-1" role="status">{stage === "error" ? error : stage === "loading" ? "Öppnar …" : stage === "permission" ? "Väntar på mikrofon …" : "Transkriberar …"}</p>}
      <button type="button" aria-label="Avbryt diktering" onClick={cancel} className="ml-auto rounded-full p-2 hover:bg-surface-2"><X className="size-4" /></button>
    </div>}
  </>;
}
