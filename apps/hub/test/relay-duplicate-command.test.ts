import { describe, expect, it } from "vitest";
import { olderDuplicateRequest } from "../src/gateway/relay-duplicate-command.js";

describe("older Facebook duplicate orders", () => {
  it.each([
    ["ta bort gamla inlägget då på notisens facebooksida så vi inte har udbbla", "notisen"],
    ["Ta bort gamla inlägget på Notisens Facebook-sida så vi inte har dubbla inlägg.", "notisen"],
    ["radera det äldre inlägget på BodenNytts facebooksida", "bodennytt"],
    ["Plocka ner den gamla posten från MalmöDirekts FB-sida, tack!", "malmodirekt"],
    ["Ta bort det gamla Facebook-inlägget", ""],
    ["Ta bort det gamla inlägget och behåll det nya", ""],
    ["ta bort det gamla", ""],
    ["  AVPUBLICERA   DET ÄLDRE FB-INLÄGGET  NU! ", ""],
    ["Ta ner gamla inlägget på Facebook", ""],
  ])("recognizes the complete instruction %s", (text, value) => {
    expect(olderDuplicateRequest(text)).toEqual({ type: "older", value });
  });

  it.each([
    "Ta bort inlägget", "ta bort gamla", "ta bort gamla inlägg", "ta bort alla gamla inlägg",
    "Ta bort det nya inlägget", "Ta bort det senaste", "Ta bort det gamla utkastet", "Ta bort det gamla fotot",
    "Ta inte bort det gamla", "Ta bort det gamla om det är fel", "Ta bort det gamla inlägget men vänta",
    "Ta bort det gamla och det nya", "Ta bort det gamla och behåll det nya men inte nu",
    "Ta bort det gamla så vi inte har ångrat oss", "Ta bort det gamla så vi inte har dubbla. Avvakta.",
    "Ta bort det gamla?", "Kan du ta bort det gamla?", "Har du tagit bort det gamla Facebook-inlägget?",
    "En läsare skrev: ta bort det gamla", "> Ta bort det gamla", "”Ta bort det gamla”", "Ta bort det gamla\n",
    "Ta bort det gamla\u200b", "Ta bort det gamla\u2028nu", "Ta bort det gamla" + " ".repeat(201),
    "Ta bort det gamla på Instagram", "Ta bort det gamla på Notisens och BodenNytts facebooksidor",
    "Ta bort det gamla på hans facebooksida", "Ta bort det gamla på okänds facebooksida",
    "Ta bort det gamla på Notisens facebooksida https://example.org", "Ta bort det gamla med Relay-id 123",
  ])("does not grant authority for %s", text => {
    expect(olderDuplicateRequest(text)).toBeNull();
  });
});
