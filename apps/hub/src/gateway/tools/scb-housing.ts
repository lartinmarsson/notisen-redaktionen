import { ToolError } from "../types.js";

// This is the entire network request. No URL, filters, questions or other data from a
// conversation are interpolated. The selection happens locally, below.
export const HOUSING_SOURCE = "https://statistikdatabasen.scb.se/api/v2/tables/TAB4193/data?lang=sv&valueCodes%5BRegion%5D=*&valueCodes%5BHustyp%5D=*&valueCodes%5BUpplatelseform%5D=*&valueCodes%5BTid%5D=*&valueCodes%5BContentsCode%5D=*&outputFormat=json-stat2";

type Selection = { region: string; years: string[] | null };

/** A single SCB dataset, never a host-wide exception. Recognise its narrow GET form as well. */
export function housingSelection(raw: string): Selection | null {
  const local = /^scb:TAB4193:(\d{2}|\d{4})$/.exec(raw);
  if (local) return { region: local[1]!, years: null };
  if (!/^https:\/\/(?:www\.)?statistikdatabasen\.scb\.se\/api\/v2\/tables\/TAB4193\/data\?[^#\s]+$/.test(raw)) return null;
  const params = new Map<string, string>();
  for (const [k, v] of new URL(raw).searchParams) {
    const key = k.toLowerCase();
    if (params.has(key)) return null;
    switch (key) {
      case "lang": if (v !== "sv") return null; break;
      case "outputformat": if (v !== "csv" && v !== "json-stat2") return null; break;
      case "valuecodes[region]": if (!/^(?:\d{2}|\d{4})$/.test(v)) return null; break;
      case "valuecodes[tid]": if (!/^(?:19|20)\d\d(?:,(?:19|20)\d\d){0,34}$/.test(v)) return null; break;
      default: return null;
    }
    params.set(key, v);
  }
  const region = params.get("valuecodes[region]");
  return region ? { region, years: params.get("valuecodes[tid]")?.split(",") ?? null } : null;
}

type Axis = { category: { index: Record<string, number>; label: Record<string, string> } };
type Dataset = {
  label: string;
  updated?: string;
  note?: string[];
  id: string[];
  size: number[];
  dimension: Record<string, Axis>;
  extension: { px: { tableid: string } };
  value: (number | null)[];
};

/** JSON-stat2 uses row-major order. Resolve every index by code, never by display name. */
export function housingEvidence(body: string, selection: Selection): string {
  let data: Dataset;
  try {
    data = JSON.parse(body);
    if (data.extension.px.tableid !== "TAB4193" ||
      data.id.join(",") !== "Region,Hustyp,Upplatelseform,ContentsCode,Tid" ||
      data.size.length !== 5 || data.size[1] !== 2 || data.size[2] !== 3 || data.size[3] !== 1 ||
      !Array.isArray(data.value) || data.value.length !== data.size.reduce((n, size) => n * size, 1)) throw Error();
    for (const [i, key] of data.id.entries()) {
      const positions = Object.values(data.dimension[key]!.category.index);
      if (positions.length !== data.size[i] || new Set(positions).size !== positions.length ||
        positions.some((p) => !Number.isInteger(p) || p < 0 || p >= positions.length)) throw Error();
    }
    const { Region, Tid, Hustyp, Upplatelseform } = data.dimension;
    const region = Region!.category.index[selection.region];
    if (region == null) throw new ToolError("Regionkoden finns inte i SCB:s tabell TAB4193. Kontrollera koden.");
    const label = Region!.category.label[selection.region];
    if (!label || data.dimension.ContentsCode!.category.index["0000005O"] !== 0) throw Error();
    const years = selection.years ?? Object.keys(Tid!.category.index).sort();
    const cell = (house: string, tenure: string, year: number) => {
      const h = Hustyp!.category.index[house], u = Upplatelseform!.category.index[tenure];
      if (h == null || u == null) throw Error();
      const value = data.value[((region * 2 + h) * 3 + u) * data.size[4]! + year];
      if (value === null) return "..";
      if (!Number.isSafeInteger(value)) throw Error();
      return String(value);
    };
    return [
      "SCB · TAB4193 · " + data.label,
      "Lokalt urval ur hela tabellen för " + selection.region + " " + label + (data.updated ? " · Uppdaterad " + data.updated : ""),
      "Antal lägenheter, inte antal hus. .. = uppgift saknas.",
      "År | Småhus (hyresrätt, bostadsrätt, äganderätt) | Flerbostadshus (samma ordning)",
      ...years.map((y) => {
        const year = Tid!.category.index[y];
        if (year == null) return y + " | Året saknas i tabellen";
        const group = (house: string) => ["1", "2", "3"].map((u) => cell(house, u, year)).join(", ");
        return y + " | " + group("SMÅHUS") + " | " + group("FLERBO");
      }),
      ...(data.note ?? []),
      "Källa: " + HOUSING_SOURCE,
    ].join("\n");
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError("SCB:s tabell TAB4193 var ofullständig eller hade bytt format. Använd inga siffror från detta uppslag.");
  }
}
