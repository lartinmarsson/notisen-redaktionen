import { describe, expect, it } from "vitest";
import { relayStatusQuestion } from "../src/gateway/relay-status-question.js";

describe("Facebook post status is a read, not a new removal order", () => {
  it.each([
    "har du tagit bort facebookinlägget",
    "har du tagit bort även på facebook",
    "Ser du att det facebookinlägget finns om den artikeln",
    "Är Facebookinlägget borta? Relay-id aaaaaaaaaaaaaaaaaaaaaaaa",
    "Är den kvar på FB för artikeln https://testnytt.se/nyhet/skridskor-1234?",
    "Har du även tagit bort inlägget från Facebook?",
    "  Har   du tagit bort den på FB också??  ",
    "Har Rille plockat ner Facebook-inlägget?",
    "Tog ni bort posten på FB?",
    "Avpublicerade du Facebookposten?",
    "Har inlägget på Facebook tagits bort?",
    "Blev den borttagen från Facebook också?",
    "Har det blivit borttaget på Facebook?",
    "Är FB-inlägget borttaget?",
    "Är den borta på facebook nu",
    "Är artikeln avpublicerad även på FB?",
    "Ligger Facebook-inlägget fortfarande uppe?",
    "Finns det kvar på fb?",
    "Syns inlägget fortfarande på Facebook?",
    "Kan du kolla om inlägget ligger kvar på Facebook?",
  ])("recognizes %s", text => expect(relayStatusQuestion(text)).toBe(true));

  it.each([
    "kan du ta bort på Facebook",
    "Ta bort Facebook-inlägget direkt!",
    "Ta bort Facebook-inlägget med Relay-id aaaaaaaaaaaaaaaaaaaaaaaa",
    "Är den kvar på FB? https://testnytt.se/nyhet/skridskor-1234 lägg upp den igen",
    "Kan du inte ta bort den på FB?",
    "Ta inte bort det på Facebook.",
    "Har du möjlighet att ta bort inlägget på Facebook?",
    "Be Rille ta ner det på FB",
    "Har du tagit bort även på Facebook? Gör det annars.",
    "Är den kvar på Facebook och kan du ta bort den?",
    "Har du tagit bort kommentaren på Facebook?",
    "Är Facebookkontot borttaget?",
    "Har du tagit bort det på Instagram?",
    "Har du tagit bort artikeln?",
    "Har du lagt upp inlägget på Facebook?",
    "Har du tagit bort det på facebook.com?",
    "Meddelandet var ”har du tagit bort även på facebook”",
    '"Är FB-inlägget borta?"',
    "> Är FB-inlägget borta?",
    "Har du tagit bort\näven på Facebook?",
    "Är FB-inlägget borta?\u200b",
  ])("ignores %s", text => expect(relayStatusQuestion(text)).toBe(false));
});
