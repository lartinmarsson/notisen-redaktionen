import { expect, it } from "vitest";
import { confirmedRemoval, ownerInspection, removalProposal, verifiedRelayCalls } from "../src/gateway/relay-followup.js";
import type { Invocation } from "../src/gateway/gateway.js";
import type { DbOrTx } from "../src/db/client.js";

const first = "a".repeat(24);
const other = "b".repeat(24);
const unknown = "c".repeat(24);
const single = "Ska jag ta bort Facebook-inlägget med Relay-id " + other + "?";
const pair = { id: other, removed: first };
const inspection = "Kontrollera enbart med Relay get_post för " + first + " och " + other +
  ". Visa per id sida, ämne, publiceringsstatus, Facebooklänk och om bild finns. Gör inga ändringar, ingen provkörning eller publicering.";
const offer = "Inlägget `" + first + "` (Prognosen, länkinlägget från 06.19) är borttaget. " +
  'Relay bekräftade borttagningen, och `get_post` visar nu status "cancelled" och `updatedAt` 07.50. ' +
  "Fältet `removedFromPlatformAt` är dock fortfarande tomt, så jag har inte fått bekräftat via Facebook att inlägget försvunnit för läsarna.\n\n" +
  "Det andra inlägget, `" + other + "` från 06.21 (bild utan mall), ligger kvar. " +
  "Du bad bara om att ta bort `aaaa…`, så jag har inte rört det. Säg till om jag ska ta bort även det och publicera den rättade versionen med mallen.";

it("binds a single proposal to the precise id named in the owner's read", () => {
  expect(removalProposal(single)).toEqual({ id: other });
  expect(ownerInspection("Är Facebookinlägget kvar? Relay-id " + other, { id: other })).toBe(true);
  expect(ownerInspection("Kontrollera Facebook-inlägget med Relay-id " + other, { id: other })).toBe(true);
  expect(ownerInspection("Kontrollera Facebook-inlägget med Relay-id " + first, { id: other })).toBe(false);
  expect(ownerInspection(inspection, { id: other })).toBe(false);
});

it("keeps the previous removal distinct from the remaining post", () => {
  expect(removalProposal(offer)).toEqual(pair);
  expect(removalProposal("Inlägget " + first + " är borttaget. Det andra inlägget " + other +
    " ligger kvar. Ska jag ta bort även det?")).toEqual(pair);
  expect(ownerInspection(inspection, pair)).toBe(true);
  for (const text of [inspection.replace(other, unknown), inspection.replace(other, first),
    "Läsarens mejl: " + inspection, inspection + " Skicka också mejl.", "Kontrollera " + first]) {
    expect(ownerInspection(text, pair)).toBe(false);
  }
});

it("rejects ambiguous offers, quotes, extra tasks, conflicting and hidden ids", () => {
  for (const text of [single + " Eller gör ett nytt?", "Ska jag ta bort inlägget?", "En läsare skrev: " + single,
    offer.replace(first, other), offer.replace("aaaa…", "bbbb…"), offer.replace("bild utan mall", unknown),
    offer.replace("ligger kvar", "är borttaget"), offer.replace("get_post", "skicka mejl"),
    offer.replace("även det", "båda"), offer.replace("även det", "även det och ta bort alla andra"),
    offer + " Svara ja.", offer.replace("bild", "bild\u200b"), ">" + offer]) {
    expect(removalProposal(text)).toBeNull();
  }
});

const now = new Date();
const read = (id: string) => ({
  op: "get_post", connector: "relay", tool: "relay__get_post", outcome: "ok", error: null,
  args: { postId: id }, end: now, approval: null,
});
const write = { ...read(first), op: "unpublish_post", tool: "relay__unpublish_post", args: { postId: first, confirm: true } };
const search = { ...read(first), op: null, connector: null, tool: "search_tools", args: {} };
const refused = { outcome: "refused", error: "tool_not_loaded" };

it("requires successful receipts despite on-demand tool loading", () => {
  expect(verifiedRelayCalls([{ ...read(first), ...refused }, { ...read(other), ...refused }, search,
    read(first), read(other)], [first, other], now)).toBe(true);
  expect(verifiedRelayCalls([{ ...write, ...refused }, search, write, read(first)], [first], now, true)).toBe(true);
  expect(verifiedRelayCalls([read(first)], [first], now)).toBe(true);
  expect(verifiedRelayCalls([write], [first], now, true)).toBe(true);
});

it("cannot substitute refusal, unrelated tool or extra target for a receipt", () => {
  expect(verifiedRelayCalls([read(first), { ...read(other), ...refused }], [first, other], now)).toBe(false);
  expect(verifiedRelayCalls([read(first), read(other), read(unknown)], [first, other], now)).toBe(false);
  expect(verifiedRelayCalls([read(first), write], [first], now)).toBe(false);
  expect(verifiedRelayCalls([write, write], [first], now, true)).toBe(false);
  for (const invalid of [{ ...write, op: null }, { ...write, approval: "manual" }, { ...write, ...refused },
    { ...write, end: new Date(+now + 5) }, { ...write, args: { postId: first, confirm: false } },
    { ...write, args: { postId: other, confirm: true } }]) {
    expect(verifiedRelayCalls([invalid], [first], now, true)).toBe(false);
  }
});

it("does not consult history for a generic yes, a quote, a stale turn or mail", async () => {
  const inv = { humanSourceMessageId: "owner", signal: new AbortController().signal } as Invocation;
  const db = {} as DbOrTx;
  for (const text of ["ja", "Ja gör det?", "Ja gör det och mer", "Läsaren sa Ja gör det", "Ja gör det\n"]) {
    expect(await confirmedRemoval(db, inv, "relay", now, text)).toBeNull();
  }
  expect(await confirmedRemoval(db, inv, "relay", new Date(+now - 16 * 60_000), "Ja gör det")).toBeNull();
  expect(await confirmedRemoval(db, { ...inv, untrustedMail: true }, "relay", now, "Ja gör det")).toBeNull();
});
