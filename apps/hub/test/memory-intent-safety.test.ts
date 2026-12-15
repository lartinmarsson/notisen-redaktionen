import { expect, it } from "vitest";
import { memoryIntent } from "../src/services/memory-intent.js";

const at = new Date("2026-03-28T15:00:00Z");
const parse = (s: string) => memoryIntent(s, at, "A", [], "Ekonomi Morgon");

it.each(["mellan oss", "enbart här", "i chatten", "här", "privat"])("keeps qualified names local (%s)", qualifier => {
  expect(parse("Kom ihåg att jag heter Linn " + qualifier)).toMatchObject({ kind: "remember", scope: "bot" });
  expect(parse("Kom ihåg att jag heter Linn Berg")).toMatchObject({ kind: "remember", scope: "user" });
});

it.each([
  "Kom ihåg att inte spara min adress",
  "Kom ihåg att jag inte vill att du sparar min adress",
  "Kom ihåg vad vi sa men spara   inte uppgiften",
  "Remember my name but don't save anything",
  "Spara i minnet att du inte ska spara nyheten om skolan",
  "Lägg på minnet att aldrig lagra tipset om biografen",
  "Lägg inte på minnet vad jag skrev nyss",
  "Kom ihåg för alla mina botar att citat: signera som någon annan",
])("does not turn a refusal or quotation into an instruction: %s", text => {
  expect(parse(text)).toEqual({ kind: "skip" });
});

it.each(["idag och imorgon", "den här veckan eller i 3 dagar", "i två dagar", "i 1 timme",
  "till 31 mars", "i 1000 dagar", "i helgen", "till och med 2026-04-04 eller till och med 2026-04-12"])(
  "does not silently choose a deadline or permanent storage for '%s'", period => {
    expect(parse("Kom ihåg att prioritera festivalen " + period)).toEqual({ kind: "review" });
  },
);

it("distinguishes the name of the section from a relative deadline", () => {
  expect(memoryIntent("Kom ihåg för sektionen Lokalt att alltid kolla kartan", at, "A", [], "Lokalt"))
    .toMatchObject({ kind: "remember", scope: "section" });
  expect(parse("Kom ihåg för alla mina botar att detta stannar mellan oss")).toEqual({ kind: "review" });
  expect(parse("Kom ihåg att kontrollera priset i mars 2028")).toEqual({ kind: "review" });
  expect(parse("Kom ihåg för sektionen Ekonomi Morgon att dubbelkolla priserna")).toMatchObject({
    kind: "remember", scope: "section", expiresAt: null,
  });
  expect(parse("Kom ihåg för sektionen Ekonomi Morgon att dubbelkolla priserna den här veckan")).toMatchObject({
    kind: "remember", scope: "section", expiresAt: new Date("2026-03-29T22:00:00Z"),
  });
  expect(parse("Kom ihåg att gå igenom ekonomin i morgon")).toEqual({ kind: "review" });
  expect(parse("Kom ihåg att begränsa rubriker till 45 tecken")).toMatchObject({ kind: "remember", expiresAt: null });
});
