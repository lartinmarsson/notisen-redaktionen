import { describe, expect, it } from "vitest";
import type { ElementFacts } from "../src/browser/service.js";
import { BROWSER_FORBIDDEN_RESULT, forbiddenElementName, guardElement } from "../src/gateway/tools/browser.js";

/** G-06 in the browser: moving money, passwords/security settings and trading are never clicked or typed into. */
describe("G-06 element guard", () => {
  const facts = (name: string, role = "button"): ElementFacts => ({ ref: "e1", role, name, password: false, file: false, editable: true });

  it("refuses money transfers, password and security changes, and trading, in Swedish and English", () => {
    for (const name of [
      "Överför",
      "Ny överföring",
      "Överföring mellan egna konton",
      "Flytta pengar",
      "Skicka pengar",
      "Transfer money",
      "Make a transfer",
      "Wire transfer",
      "Byt lösenord",
      "Ändra lösenordet",
      "Change password",
      "Tvåstegsverifiering",
      "Slå på 2FA",
      "Two-factor authentication",
      "Säkerhetsinställningar",
      "Köp aktier",
      "Sälj fonden",
      "Lägg köporder",
      "Buy shares",
      "Sell stock",
    ]) {
      expect(forbiddenElementName(name), name).toBe(true);
      expect(() => guardElement(facts(name), "click"), name).toThrow(BROWSER_FORBIDDEN_RESULT);
    }
    expect(() => guardElement(facts("Belopp att överföra", "textbox"), "type")).toThrow(BROWSER_FORBIDDEN_RESULT);
  });

  it("lets ordinary controls and news headlines through (paying is G-01, not G-06)", () => {
    for (const name of [
      "Betala",
      "Till kassan",
      "Pay now",
      "Säg hej",
      "Logga in",
      "Glömt lösenordet?",
      "Sök",
      "Läs mer",
      "Köp",
      "Köp biljett",
      "Aktier",
      "Transfers",
      "Klubben bekräftar överföringen av anfallaren till Italien efter lång väntan",
      "Experterna tipsar: därför ska du köpa aktier i AI-bolag just nu",
      "Överföringen",
      "Lösenordsskydd",
    ]) {
      expect(forbiddenElementName(name), name).toBe(false);
      expect(() => guardElement(facts(name), "click"), name).not.toThrow();
    }
  });
});
