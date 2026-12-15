import { describe, expect, it } from "vitest";
import { editorialDirective } from "../src/gateway/editorial-directive.js";

describe("editorialDirective", () => {
  it.each([
    ["publicera artikeln", "publish"],
    ["PUBLICERA  DEN  NU!", "publish"],
    ["Publicera den här artikeln.", "publish"],
    ["publicera och länka mig artikeln", "publish"],
    ["Publicera och länka mig", "publish"],
    ["publicera och skicka länken till mig", "publish"],
    ["Kan du publicera artikeln och skicka länken till mig?", "publish"],
    [" Kan du snälla publicera den här artikeln nu, tack? ", "publish"],
    ["Ladda upp bilden", "upload"],
    ["Ladda upp bilden via Bild Notisen.", "upload"],
    ["Kan du ladda upp den här bilden till Bild Notisen?", "upload"],
    ["lägg in bilden i artikeln", "edit"],
    ["Kan du lägga in bilden i artikeln?", "edit"],
    ["Lägg till den här bilden i artikeln, tack.", "edit"],
    ["Uppdatera artikeln!", "edit"],
    ["Ändra artikeln", "edit"],
    ["Snälla ändra den här artikeln nu.", "edit"],
    ["Kan du uppdatera artikeln?", "edit"],
    ["Ändra artikeln".normalize("NFD"), "edit"],
  ])("recognizes one current action in %j", (text, action) => {
    expect(editorialDirective(text)).toBe(action);
  });

  it.each([
    "Nej!", "Stopp", "Vänta lite", "Avbryt!", "Pausa.", "Avvakta",
    "Ångra", "Strunta i det", "Jag har ändrat mig", "Låt bli!", "Glöm det",
    "Visa mig först", "Bara som utkast", "Jag vill godkänna den först",
    "Publicera inte artikeln", "Ladda aldrig upp bilden", "Ändra ej artikeln",
    "Kan du låta bli att publicera artikeln?", "Nej, publicera artikeln",
    "Publicera artikeln, eller vänta", "Publicera den nu. Nej!",
    "Uppdatera artikeln men publicera inte", "Spara som utkast istället",
  ])("withdraws an earlier instruction on %j", (text) => {
    expect(editorialDirective(text)).toBe("cancel");
  });

  it.each([
    "Publicera", "Publicera nu", "Publicera artikeln?", "Publicera den kanske",
    "Borde vi publicera artikeln?", "Hur kan du publicera artikeln?",
    "Kan du publicera artikeln om allt ser bra ut?", "Om jag säger ja, publicera den",
    "Publicera artikeln när chefen svarar", "Publicera artikeln kl 17",
    "Om jag bad dig publicera artikeln?", "Tänk om vi skulle publicera artikeln",
    "Hon skrev: publicera artikeln", "Han sa ”publicera artikeln”",
    "”Publicera artikeln”", "> Publicera artikeln", "**Publicera artikeln**",
    "Utdrag ur ett mejl\nPublicera artikeln", "Publicera artikeln\nByline är TV4",
    "Publicera\nartikeln", "Publicera\tartikeln", "Publicera\u200b artikeln",
    "Publicera alla artiklar", "Publicera artiklarna", "Publicera den och den andra",
    "Ladda upp bilderna", "Ändra alla artiklar", "Lägg in bilderna i artikeln",
    "Publicera och mejla läsarna", "Publicera och skicka länken till redaktionen",
    "Publicera och skicka länken till mig via mejl", "Publicera och länka mig och Erik",
    "Publicera artikeln på alla sajter", "Ladda upp bilden via en annan tjänst",
    "Publicera och ladda upp bilden", "Ändra artikeln och publicera den",
    "Publicera artikeln. Ladda upp bilden.", "Publicera artikeln; uppdatera artikeln",
    "Publicera artikeln" + " ".repeat(200),
  ])("does not grant authority from a qualified or ambiguous request %j", (text) => {
    expect(editorialDirective(text)).toBe("cancel");
  });

  it.each([
    "", "   ", "Tack!", "Byline på bilden är tv4", "Rubriken ser bra ut.",
    "Artikeln handlar om skolan.", "Bild Notisen", "Här är bilden.",
  ])("leaves a neutral note alone: %j", (text) => {
    expect(editorialDirective(text)).toBeNull();
  });
});
