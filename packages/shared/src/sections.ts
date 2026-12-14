import { z } from "zod";
import { IdSchema } from "./common.js";

/**
 * Sections: a person's own headings in the sidebar for sorting their bots ("Redaktionen", "Finans").
 * Sorting only: a section changes nothing about what a bot may do, and nobody else sees it.
 */

export const SECTION_NAME_MAX = 40;
export const SECTIONS_MAX = 30;

export const SectionNameSchema = z.string().trim().min(1, "Skriv ett namn").max(SECTION_NAME_MAX);

export const BotSectionSchema = z.object({
  id: IdSchema,
  name: z.string(),
  /** Order in the sidebar, lowest first. */
  position: z.number().int(),
});
export type BotSection = z.infer<typeof BotSectionSchema>;

/** GET /bot-sections, PUT /bot-sections/order */
export const BotSectionsResponseSchema = z.object({ sections: z.array(BotSectionSchema) });
export type BotSectionsResponse = z.infer<typeof BotSectionsResponseSchema>;

/** POST /bot-sections, PATCH /bot-sections/:id */
export const BotSectionResponseSchema = z.object({ section: BotSectionSchema });
export type BotSectionResponse = z.infer<typeof BotSectionResponseSchema>;

export const CreateBotSectionRequestSchema = z.object({ name: SectionNameSchema });
export type CreateBotSectionRequest = z.infer<typeof CreateBotSectionRequestSchema>;

export const UpdateBotSectionRequestSchema = z.object({ name: SectionNameSchema });
export type UpdateBotSectionRequest = z.infer<typeof UpdateBotSectionRequestSchema>;

/** PUT /bot-sections/order: every one of the person's sections, in the wanted order. */
export const OrderBotSectionsRequestSchema = z.object({ ids: z.array(IdSchema).max(SECTIONS_MAX) });
export type OrderBotSectionsRequest = z.infer<typeof OrderBotSectionsRequestSchema>;
