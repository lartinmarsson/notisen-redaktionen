import { MemoryScopeSchema } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { botSections, bots } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { archiveNote, botCanSee, findActiveNote, saveNote } from "../../services/memory.js";
import { defineTool, type ToolContext, ToolError, ToolRefusal } from "../types.js";

const audience = { user: "om dig, delas av dina bots", bot: "bara den här boten", section: "dina bots i sektionen", company: "företaget, alla dina bots" };

async function ownedSection(ctx: ToolContext) {
  const [section] = await ctx.app.db.select({ id: botSections.id, name: botSections.name })
    .from(bots).innerJoin(botSections, and(eq(botSections.id, bots.sectionId), eq(botSections.ownerId, bots.ownerId)))
    .where(and(eq(bots.id, ctx.botId), eq(bots.ownerId, ctx.ownerId)));
  return section;
}

async function visibleNote(ctx: ToolContext, id: string) {
  const note = await findActiveNote(ctx.app.db, id);
  if (!note) return;
  const section = note.scope === "section" ? await ownedSection(ctx) : undefined;
  return botCanSee(note, ctx.ownerId, ctx.botId, section?.id) ? note : undefined;
}

const changed = "Anteckningen saknas, har ändrats eller är skyddad. Kontrollera minnet och försök igen.";

/** Bind the approval to the visible revision and audience before any card can be created. */
export async function prepareMemoryCall(ctx: ToolContext, tool: string, args: Record<string, unknown>) {
  const forget = tool === "forget";
  const id = forget ? args.noteId : args.replaces;
  const prepared = { ...args };
  // Never carry an unverified model-supplied stamp into the approval card.
  delete prepared.expectedUpdatedAt;
  delete prepared.sectionId;
  let shared = !forget && (args.scope === "section" || args.scope === "company" || (args.scope === "user" && !!id));
  if (typeof id === "string") {
    const note = await visibleNote(ctx, id);
    if (!note || note.protected || (!forget && note.scope !== args.scope)) throw new ToolError(changed);
    const revision = note.updatedAt.toISOString();
    if (args.expectedUpdatedAt !== undefined && args.expectedUpdatedAt !== revision) throw new ToolError(changed);
    prepared.expectedUpdatedAt = revision;
    if (forget) shared = note.scope !== "bot";
    if (note.scope === "section") {
      if (args.sectionId !== undefined && args.sectionId !== note.sectionId) throw new ToolError(changed);
      // visibleNote has already checked membership of this exact section.
      prepared.sectionId = note.sectionId;
    }
  }
  if (!forget && args.scope === "section" && !prepared.sectionId) {
    const section = await ownedSection(ctx);
    if (!section || (args.sectionId !== undefined && args.sectionId !== section.id)) {
      throw new ToolError("Boten saknar sektion eller har bytt sektion. Kontrollera var minnet ska sparas.");
    }
    prepared.sectionId = section.id;
  }
  return { args: prepared, shared };
}

export const rememberTool = defineTool({
  name: "remember",
  description:
    'Spara arbetsinstruktioner, önskemål och källor med bot (privat). user är bara personfakta som namn och roll. Dela med section eller company enbart på ägarens uttryckliga begäran.',
  schema: z.object({
    text: z.string().trim().min(1).max(1000).describe("Kort och självständig."),
    scope: MemoryScopeSchema.default("bot"),
    expiresAt: z.iso.datetime().optional().describe("Sluttid i UTC för tidsbegränsad anteckning."),
    sectionId: z.uuid().optional(),
    replaces: z.uuid().optional().describe("Id för anteckningen som ersätts."),
    expectedUpdatedAt: z.iso.datetime().optional(),
  }),
  toolClass: "write",
  categories: [],
  writesMemory: true,
  statusLine: () => "Sparar i minnet …",
  summarize: (a) => `Spara i minnet (${audience[a.scope]}): ${a.text}`,
  async describeForApproval(a, ctx) {
    const lines = [`Spara i minnet (${audience[a.scope]}):`, `"${a.text}"`];
    if (a.scope === "section") {
      const section = await ownedSection(ctx);
      if (section && section.id === a.sectionId) lines.push("Sektion: " + section.name);
    }
    if (a.expiresAt) lines.push("Gäller fram till " + new Date(a.expiresAt).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" }));
    if (a.replaces) {
      const old = await visibleNote(ctx, a.replaces);
      if (old) lines.push("", `Ersätter: "${old.text}"`);
    }
    return lines.join("\n");
  },
  async execute(args, ctx) {
    // M-04: memory is only written from what a person wrote, and that message is the source.
    if (!ctx.humanSourceMessageId) {
      throw new ToolRefusal(
        "Minne får bara sparas i ett uppdrag som en person har startat med ett eget meddelande. Inget sparades.",
      );
    }
    const old = args.replaces ? await visibleNote(ctx, args.replaces) : undefined;
    if (args.scope === "section" && !args.sectionId) throw new ToolError("Bekräfta sektionen på nytt.");
    if (args.replaces && (!old || old.protected || old.scope !== args.scope ||
      old.updatedAt.toISOString() !== args.expectedUpdatedAt)) throw new ToolError(changed);
    const expiresAt = args.expiresAt ? new Date(args.expiresAt) : undefined;
    if (expiresAt && expiresAt <= ctx.app.clock.now()) throw new ToolError("Sluttiden har passerat.");
    const note = await saveNote(ctx.app, {
      ownerId: ctx.ownerId,
      botId: ctx.botId,
      scope: args.scope,
      text: args.text,
      sourceMessageId: ctx.humanSourceMessageId,
      old, expiresAt, sectionId: args.sectionId,
      createdBy: "request",
    }).catch(e => {
      if (e instanceof AppError) throw new ToolError(e.message);
      throw e;
    });
    return old
      ? `Sparat. Anteckning ${old.id} ersattes av ${note.id}.`
      : `Sparat i minnet med id ${note.id}.`;
  },
});

export const forgetTool = defineTool({
  name: "forget",
  description: "Arkivera en inaktuell anteckning på begäran. Kan återställas under Kunskap.",
  schema: z.object({
    noteId: z.uuid().describe("Anteckningens id."),
    expectedUpdatedAt: z.iso.datetime().optional(),
    sectionId: z.uuid().optional(),
  }),
  toolClass: "write",
  categories: [],
  writesMemory: true,
  statusLine: () => "Glömmer …",
  summarize: (a) => `Glöm anteckningen ${a.noteId}`,
  async describeForApproval(a, ctx) {
    const note = await visibleNote(ctx, a.noteId);
    return note
      ? `Arkivera anteckningen (${audience[note.scope]}):\n"${note.text}"`
      : `Glömma anteckningen ${a.noteId} (den finns inte eller är inte botens).`;
  },
  async execute(args, ctx) {
    const note = await visibleNote(ctx, args.noteId);
    if (!note || !ctx.humanSourceMessageId || note.updatedAt.toISOString() !== args.expectedUpdatedAt ||
        (note.scope === "section" && note.sectionId !== args.sectionId) ||
        !(await archiveNote(ctx.app, note, "Glömd på begäran", ctx.botId))) {
      throw new ToolError(changed);
    }
    return `Anteckning ${note.id} är arkiverad. Den går att återställa under Kunskap.`;
  },
});
