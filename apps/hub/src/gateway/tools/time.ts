import { z } from "zod";
import { formatStockholm } from "../../lib/time.js";
import { defineTool } from "../types.js";

export const getCurrentTimeTool = defineTool({
  name: "get_current_time",
  description: "Ger aktuellt datum och klockslag i Sverige (Europe/Stockholm).",
  schema: z.object({}),
  toolClass: "read",
  categories: [],
  statusLine: () => "Kollar klockan …",
  summarize: () => "Läsa av aktuell tid",
  async execute() {
    const now = new Date();
    return `Just nu: ${formatStockholm(now)} (Europe/Stockholm). ISO: ${now.toISOString()}`;
  },
});
