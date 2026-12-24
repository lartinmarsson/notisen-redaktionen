import { expect, it } from "vitest";
import { extractPage, findContacts } from "../src/gateway/tools/page-reader.js";

it("keeps complete Swedish addresses, punctuation boundaries and email links in priority order", () => {
  const page = extractPage([
    "<p>Skriv till Info+Tips@Malmö.se. Eller (nytt@nyheter.örebro.se),</p>",
    "<footer><a href='mailto:%zz'>Trasig</a>",
    "<a href='mailto:info%2BTips%40malm%C3%B6.se?subject=Hej'>Mejl</a>",
    "<a href='mailto:press@xn--malm-8qa.se'>Press</a></footer>",
  ].join(""), "https://example.test");
  expect(page.contact).toBe("Kontakt på sidan: e-post info+Tips@malmö.se, press@xn--malm-8qa.se, nytt@nyheter.örebro.se");
});

it("preserves valid contact details and ignores invalid domains, extra @ signs and image file names", () => {
  const c = findContacts(
    "Logo@2x.png saknas@fel..se a@-exempel.se b@fel-.se c@domän.se@exempel.se " +
    "d@firma.se_2 Tel 08-123 45 67, org.nr 556677-8899. Förnamn@Företag.se.",
    ["mailto:fel@a..se", "mailto:du@firma.se?cc=annan@firma.se"],
  );
  expect(c).toEqual({ emails: ["du@firma.se", "Förnamn@Företag.se"], phones: ["08-123 45 67"], orgNrs: ["556677-8899"] });
});

it("never extracts a suffix of an oversized mailbox or a prefix of an oversized domain", () => {
  const local = "a".repeat(64);
  const domain = "b".repeat(63);
  const valid = local + "@" + domain + ".se";
  expect(findContacts([
    "x" + valid, "Å" + valid, "a@b" + domain + ".se", "t@bra.se." + "x".repeat(256),
  ].join(" ")).emails).toEqual([]);
  expect(findContacts(valid).emails).toEqual([valid]);
});

it("handles near-limit page tokens with and without @ while retaining later contacts", () => {
  const token = "A".repeat(950_000);
  expect(findContacts(token).emails).toEqual([]);
  expect(findContacts(token + "@domän.se press@firma.se").emails).toEqual(["press@firma.se"]);
});
