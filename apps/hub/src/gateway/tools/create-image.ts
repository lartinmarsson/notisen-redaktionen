import { randomBytes } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { models, providers } from "../../db/schema.js";
import { checkRoom, workspaceFullMessage } from "../../files/quota.js";
import { attachments } from "../../files/workspace.js";
import { ProviderError } from "../../providers/types.js";
import { privateThreadId } from "../../services/bots.js";
import { insertMessageRow, publishMessageCreated } from "../../services/messages.js";
import { getSettings } from "../../services/settings.js";
import { defineTool, type ToolContext, ToolError } from "../types.js";
import { workspaceRoot } from "./workspace.js";

/** The sizes OpenAI's image models take; without a format the model picks. */
const SIZES = { square: "1024x1024", landscape: "1536x1024", portrait: "1024x1536" } as const;
const FORMAT_NAMES = { square: "kvadrat", landscape: "liggande", portrait: "stående" } as const;

const NO_MODEL = "Ingen bildmodell är vald. En admin väljer den under Inställningar → Admin.";

/** "En röd räv i snö, akvarell" → "en-rod-rav-i-sno-akvarell" (at most 40 characters). */
export function imageSlug(prompt: string): string {
  const slug = prompt
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "bild";
}

// There is one selected image model per hub. Keep only the rate limit, never
// the request or provider response. Changing the connection clears the pause.
const imagePauses = new WeakMap<ToolContext["app"], { key: string; until: number }>();
function imageLimit(until: number) {
  const at = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", dateStyle: "short", timeStyle: "medium" }).format(until);
  return new ToolError("Bildmodellen har nått sin gräns (HTTP 429). Nästa försök tidigast " + at +
    " svensk tid. Gör inga fler bildanrop nu. Sök en befintlig bild i bildbanken om uppdraget tillåter det.");
}

/** The admin's image model with its provider, or a Swedish reason why there is none to use. */
async function imageModel(ctx: Pick<ToolContext, "app">) {
  const { imageModelId } = await getSettings(ctx.app.db);
  if (!imageModelId) throw new ToolError(NO_MODEL);
  const [row] = await ctx.app.db
    .select({ model: models, provider: providers })
    .from(models)
    .innerJoin(providers, eq(providers.id, models.providerId))
    .where(eq(models.id, imageModelId));
  if (!row || row.model.purpose !== "image" || !row.model.enabled || !row.provider.enabled) {
    throw new ToolError("Den valda bildmodellen är avstängd eller borttagen. En admin väljer en ny under Inställningar → Admin.");
  }
  if (row.provider.kind !== "openai-compatible") throw new ToolError("Den valda bildmodellens leverantör kan inte skapa bilder.");
  return row;
}

/**
 * The bot makes a picture with the admin's image model. The picture is saved in the owner's workspace
 * (bilder/) and, in the bot's own thread with its owner, shown there as an attached file. Elsewhere
 * (a group, another bot's question) it is only saved: nobody else can open the owner's workspace.
 * Class write, so a scan never makes pictures; no category, so it needs no card.
 */
export const createImageTool = defineTool({
  name: "create_image",
  description: "Skapa en bild ur en beskrivning. Sparas i arbetsytan (bilder/) och visas för ägaren i er tråd.",
  schema: z.object({
    prompt: z.string().trim().min(3).max(4000).describe("Vad bilden ska visa: motiv, stil, ljus, ev. text i bilden."),
    format: z.enum(["square", "landscape", "portrait"]).optional().describe("Kvadrat, liggande eller stående."),
  }),
  toolClass: "write",
  categories: [],
  needsImageModel: true,
  statusLine: () => "Skapar en bild …",
  summarize: (a) => `Skapa en bild${a.format ? ` (${FORMAT_NAMES[a.format]})` : ""}: ${a.prompt}`,
  async execute(args, ctx) {
    const image = await renderImage(ctx, args);
    return storeImage(ctx, args.prompt, image);
  },
});

// The news desk sends only newly rendered bytes to Bildnotisen. Share the
// provider and its cooldown, without creating an attachment or reading a file.
export async function renderImage(ctx: Pick<ToolContext, "app" | "signal">,
  args: { prompt: string; format?: keyof typeof SIZES }) {
    const { model, provider } = await imageModel(ctx);
    const key = JSON.stringify([provider.id, provider.updatedAt.getTime(), model.id, model.name]);
    const pause = imagePauses.get(ctx.app);
    if (pause?.key === key && pause.until > ctx.app.clock.now().getTime()) throw imageLimit(pause.until);
    let image;
    try {
      image = await ctx.app.providers.openAICompatible(provider).generateImage({
        model: model.name,
        prompt: args.prompt,
        ...(args.format ? { size: SIZES[args.format] } : {}),
        signal: ctx.signal,
      });
    } catch (err) {
      if (err instanceof ProviderError && err.status === 429) {
        const delay = err.retryAfterMs && Number.isFinite(err.retryAfterMs) && err.retryAfterMs > 0
          ? Math.min(err.retryAfterMs, 7 * 86400_000) : 60_000;
        const previous = imagePauses.get(ctx.app);
        const until = Math.max(previous?.key === key ? previous.until : 0, ctx.app.clock.now().getTime() + delay);
        imagePauses.set(ctx.app, { key, until });
        throw imageLimit(until);
      }
      if (err instanceof ProviderError) throw new ToolError(`Bilden kunde inte skapas. ${err.message}`);
      throw err;
    }

    return image;
}

async function storeImage(ctx: ToolContext, prompt: string, image: Awaited<ReturnType<typeof renderImage>>) {
    const { dataDir } = ctx.app.config;
    const room = await checkRoom(dataDir, ctx.ownerId, ctx.app.config.workspace.maxTotalBytes, image.data.length);
    if (!room.ok) throw new ToolError(workspaceFullMessage(room.used, image.data.length, room.limit), { code: "workspace_full" });
    const root = workspaceRoot(dataDir, ctx.ownerId);
    await mkdir(root, { recursive: true });
    // "bilder" may be a link someone made in the workspace: the picture must still land inside it.
    const dir = path.join(await realpath(root), "bilder");
    await mkdir(dir, { recursive: true });
    if (!(await realpath(dir)).startsWith((await realpath(root)) + path.sep)) {
      throw new ToolError("Mappen bilder i arbetsytan pekar utanför arbetsytan.");
    }
    const name = `${new Date().toISOString().slice(0, 10)}-${imageSlug(prompt)}-${randomBytes(2).toString("hex")}.${image.ext}`;
    await writeFile(path.join(dir, name), image.data);
    const shown = `/workspace/bilder/${name}`;

    if (ctx.exchange || ctx.threadId !== (await privateThreadId(ctx.app.db, ctx.botId))) {
      return `Bilden är sparad som ${shown} (${image.data.length} byte) i ägarens arbetsyta. Den visas inte här: bara ägaren kan öppna arbetsytan.`;
    }
    const files = await attachments(dataDir, ctx.ownerId, [`bilder/${name}`]);
    const row = await insertMessageRow(ctx.app.db, {
      threadId: ctx.threadId,
      senderType: "bot",
      senderBotId: ctx.botId,
      text: "Här är bilden.",
      runId: ctx.runId,
      files,
    });
    publishMessageCreated(ctx.app, { id: ctx.botId, ownerId: ctx.ownerId }, row);
    return `Bilden är sparad som ${shown} (${image.data.length} byte) och visas nu för ägaren i tråden. Du ser den inte själv; svara kort.`;
}
