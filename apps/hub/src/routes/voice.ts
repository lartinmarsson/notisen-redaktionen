import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { AppError, badRequest } from "../lib/errors.js";
import { parse } from "../lib/validate.js";

const voiceQuery = z.object({
  format: z.enum(["webm", "mp4", "ogg"]),
  language: z.enum(["sv", "en", "auto"]),
});
const MAX_BYTES = 4 * 1024 * 1024;
const signature = { webm: "1a45dfa3", mp4: "66747970", ogg: "4f676753" };

/** No workspace upload, transcript history, task or outgoing message. The client receives an editable draft. */
export function registerVoiceRoutes(app: FastifyInstance, ctx: AppContext) {
  const active = new Set<string>();
  const times = new Map<string, number[]>();
  app.get("/voice", async (req, reply) => {
    requireUser(req);
    const config = ctx.config.transcription;
    reply.header("Cache-Control", "no-store");
    return { host: config ? new URL(config.url).host : null };
  });

  app.post("/voice/transcribe", { bodyLimit: MAX_BYTES }, async (req, reply) => {
    const { id } = requireUser(req);
    reply.header("Cache-Control", "no-store");
    const config = ctx.config.transcription;
    if (!config) throw badRequest("Röstinmatning är inte konfigurerad.");
    const { format, language } = parse(voiceQuery, req.query);
    const data = req.body;
    const start = format === "mp4" ? 4 : 0;
    if (!Buffer.isBuffer(data) || data.length < 16 || data.length > MAX_BYTES ||
      data.subarray(start, start + 4).toString("hex") !== signature[format]) {
      throw badRequest("Ogiltig ljudinspelning.");
    }
    const now = Date.now();
    const recent = (times.get(id) ?? []).filter((t) => t > now - 60_000);
    if (active.has(id) || active.size >= 8 || recent.length >= 6) {
      throw new AppError(429, "rate_limited", "Flera inspelningar pågår. Försök igen om en stund.");
    }
    times.set(id, [...recent, now]);
    active.add(id);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.on("close", cancel);
    try {
      const body = new FormData();
      body.append("model", config.model);
      if (language !== "auto") body.append(config.model.startsWith("gpt-transcribe") ? "languages[]" : "language", language);
      body.append("file", new Blob([new Uint8Array(data)], { type: "audio/" + format }), "dictation." + format);
      const response = await fetch(config.url, {
        method: "POST", redirect: "error", body,
        headers: config.apiKey ? { authorization: "Bearer " + config.apiKey } : {},
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error();
      }
      const result = await response.json() as { text?: unknown };
      if (typeof result.text !== "string" || !result.text.trim() || result.text.length > 20000) throw new Error();
      return { text: result.text.trim() };
    } catch {
      throw new AppError(502, "internal_error", "Kunde inte tolka inspelningen. Försök igen eller skriv ett meddelande.");
    } finally {
      reply.raw.off("close", cancel);
      active.delete(id);
    }
  });
}
