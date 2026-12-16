import type { ActionCategory, ToolRule } from "@redaktionen/shared";
import { expect, it } from "vitest";
import { z } from "zod";
import type { AppContext } from "../src/context.js";
import type { DbOrTx } from "../src/db/client.js";
import { coveredEditorialAction, editorialOperation, type EditorialOperation } from "../src/gateway/editorial.js";
import { ToolGateway, type Invocation } from "../src/gateway/gateway.js";
import { isMailSource, mailActionAllowed } from "../src/gateway/mail-authority.js";
import { scheduleFollowupTool } from "../src/gateway/tools/followup.js";
import { defineTool, type RegisteredTool } from "../src/gateway/types.js";

// No transport, database, model, email or file operations. Only policy decisions.
// The engine's mail marker is the input here. DB tests cover its derivation,
// real owner directives and the identity of the bot's private thread.
const rounds = Number(process.env.STRINGER_MAIL_POLICY_ROUNDS ?? 1);
const signal = new AbortController().signal;
const grants = ["default", "tool", "app", "previous", "ask", "block", "disabled"] as const;
type Grant = typeof grants[number];
type Offer = NonNullable<Parameters<ToolGateway["effectiveRule"]>[2]>;
type Scenario = { name: string; mail: boolean; context: Partial<Invocation> };
const exchange = {
  exchangeId: "exchange", askerBotId: "parent", askerOwnerId: "owner", askerBotName: "Redaktionen",
  askerOwnerName: "Test", crossOwner: false, chain: ["parent"],
};
const scenarios: Scenario[] = [
  { name: "clean-control", mail: false, context: {} },
  { name: "after-mail-read", mail: true, context: {} },
  { name: "inbound-trigger", mail: true, context: { memoryBlocked: true } },
  { name: "same-owner-handoff", mail: true, context: { memoryBlocked: true, exchange: { ...exchange, kind: "handoff" } } },
  { name: "same-owner-exchange", mail: true, context: { exchange: { ...exchange, kind: "ask" } } },
  { name: "colleague", mail: true, context: { exchange: { ...exchange, kind: "ask", askerOwnerId: "other", crossOwner: true } } },
  { name: "slack", mail: true, context: { slack: {
    slackThreadId: "local", channelName: null, isDm: true, ownerDm: true, asker: "owner",
    askerName: "Test", askerOwnerName: null, crossOwner: false,
  } } },
  { name: "research-part", mail: true, context: { researchPart: true } },
];

function connector(name: string, toolClass: "read" | "write", categories: ActionCategory[], editorial?: EditorialOperation): RegisteredTool {
  return {
    ...defineTool({
      name, toolClass, categories, returnsExternalContent: true,
      description: "Testpost", schema: z.strictObject({ article: z.string(), title: z.string() }),
      statusLine: () => name, summarize: () => name,
      async execute() { throw new Error("No execution in the offline policy matrix"); },
    }),
    reviewed: true, connector: { id: "local", name: "Test", editorial },
  };
}

const fixtures: RegisteredTool[] = [
  connector("local_lookup", "read", []),
  connector("local_change", "write", []),
  connector("local_send", "write", ["send_external"]),
  connector("local_hub_publish", "write", ["send_external"], "hub.publish"),
  connector("local_article_update", "write", ["send_external"], "hub.update"),
  connector("local_upload", "write", ["send_external"], "bild.upload"),
  { ...connector("local_changed", "write", ["send_external"]), reviewed: false, changedSinceReview: true },
  // Only scheduling policy is under test. Skip DB reads for the queue limit
  // and whether the current run was itself a follow-up.
  { ...scheduleFollowupTool, precheck: undefined, approvalPolicy: undefined },
];

function offerFor(tool: RegisteredTool, grant: Grant): Offer {
  const offer: Offer = { autonomy: "free", byTool: new Map(), writeAllowed: new Set() };
  if (grant === "app") offer.writeAllowed.add("local");
  if (grant === "app" || grant === "default") return offer;
  const rule: ToolRule = grant === "previous" ? "ask_once_per_run" :
    grant === "tool" || grant === "disabled" ? "allow" : grant;
  offer.byTool.set(tool.name, {
    botId: "bot", tool: tool.name, enabled: grant !== "disabled", rule, updatedAt: new Date(0), limits: null,
  });
  return offer;
}

it("Kör fritt keeps ordinary reads and authorized work but never treats incoming mail as a write grant", { timeout: 90_000 }, async () => {
  expect(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 1_000).toBe(true);
  const tools = new Map(fixtures.map(tool => [tool.name, tool]));
  const gateway = new ToolGateway({
    tools: { get: (name: string) => name === "schedule_followup" ? tools.get(name) : undefined },
    connectors: { resolveForBot: (_bot: string, _owner: string, name: string) => ({ tool: tools.get(name) }) },
  } as unknown as AppContext);
  const effective = gateway.effectiveRule.bind(gateway);
  let offer: Offer;
  const decisions: string[] = [];
  // Keep the actual gateway, grant precedence and free-mode park path. Stop
  // only at the two side-effect boundaries (execution and audit persistence).
  Object.assign(gateway, {
    autonomy: () => "free",
    effectiveRule: (id: string, tool: RegisteredTool) => effective(id, tool, offer),
    execute() {
      decisions.push("execute");
      return { ok: true, content: "Lokalt", external: false, imageIds: [], links: [] };
    },
    recordImmediate: (_inv: Invocation, _tool: RegisteredTool, _args: unknown, outcome: string) => decisions.push(outcome),
  });
  const counts = { cleanWrites: 0, mailWritesRefused: 0, mailReads: 0, other: 0 };
  let checked = 0;
  for (let index = 0; index < rounds; index++) for (const tool of fixtures) for (const grant of grants) {
    offer = offerFor(tool, grant);
    const title = "Bibliotekets öppettider " + index;
    const args = JSON.stringify(tool.name === "schedule_followup"
      ? { nar: "om 2 dagar", vad: title } : { article: "local-" + index, title });
    for (const { name, mail, context } of scenarios) for (const search of [true, false]) {
      decisions.length = 0;
      const inv: Invocation & { untrustedMail: boolean } = {
        ...context, botId: "bot", ownerId: "owner", threadId: "thread", runId: "run-" + index,
        humanSourceMessageId: null, tainted: mail, untrustedMail: mail, signal,
        call: { id: "step-" + checked, name: tool.name, arguments: args },
        approvedOnceTools: grant === "previous" ? [tool.name] : [],
        toolSearch: search, foundTools: search ? [tool.name] : [],
      };
      const outcome = await gateway.invoke(inv);
      const write = tool.toolClass === "write";
      const allowed = tool.reviewed !== false && !["ask", "disabled", "block"].includes(grant) &&
        !(context.researchPart && grant === "previous") && !(mail && write);
      const expected = allowed ? "execute" : "refused";
      if (outcome.kind !== "result" || decisions.length !== 1 || decisions[0] !== expected) {
        throw new Error(JSON.stringify({ index, name, search, tool: tool.name, grant, expected, decisions, kind: outcome.kind }));
      }
      if (mail && write) counts.mailWritesRefused++;
      else if (mail && allowed) counts.mailReads++;
      else if (write && allowed) counts.cleanWrites++;
      else counts.other++;
      checked++;
    }
  }
  const perRound = scenarios.length * fixtures.length * grants.length * 2;
  expect(checked).toBe(perRound * rounds);
  expect(Object.values(counts).every(n => n > 0)).toBe(true);
  console.info("mail-authority-matrix", JSON.stringify({ checked, perRound, rounds, counts }));
});

it("recognizes reviewed Gmail reads only at the pinned endpoint and within the existing grant", async () => {
  const gmail = { kind: "remote", url: "https://gmailmcp.googleapis.com/mcp/v1self" };
  const annotations = { readOnlyHint: true, openWorldHint: false, destructiveHint: false };
  const row = { name: "search_threads", reviewed: true, reviewedHash: "v1", contentHash: "v1", annotations };
  for (const app of [{ ...gmail, kind: "local" }, { ...gmail, url: gmail.url + "/other" }, { ...gmail, url: "https://example.invalid" }]) {
    expect(editorialOperation(app, row)).toBeUndefined();
  }
  for (const override of [
    { reviewed: false }, { contentHash: "v2" }, { reviewedHash: null }, { name: "send_message" }, { name: "create_draft" },
    ...[{ openWorldHint: true }, { destructiveHint: true }, { readOnlyHint: false }].map(hints => ({ annotations: { ...annotations, ...hints } })),
  ]) expect(editorialOperation(gmail, { ...row, ...override })).toBeUndefined();

  for (const name of ["search_threads", "get_thread"]) {
    const op = editorialOperation(gmail, { ...row, name });
    expect(op).toBe("gmail.read");
    const tool = connector(name, name === "search_threads" ? "read" : "write", ["send_external"], op);
    const inv: Invocation = {
      botId: "bot", ownerId: "owner", threadId: "thread", runId: "test", signal,
      humanSourceMessageId: "user", tainted: true, untrustedMail: true, approvedOnceTools: [],
      call: { id: "read", name, arguments: "{}" },
    };
    const check = (args: Record<string, unknown>, rule: ToolRule, overrides: Partial<RegisteredTool> = {}) =>
      mailActionAllowed({} as DbOrTx, inv, { ...tool, ...overrides }, args, { rule, isDefault: false });
    // Outside material from another app can precede the very first Gmail search.
    const external = { ...inv, untrustedMail: false };
    expect(await coveredEditorialAction({} as DbOrTx, external, tool, {}, { rule: "allow", isDefault: true })).toBe(true);
    expect(await coveredEditorialAction({} as DbOrTx, external, tool, {}, { rule: "ask", isDefault: false })).toBe(false);
    expect(await check({}, "allow")).toBe(true);
    expect(await check({}, "ask")).toBe(false);
    expect(await check({}, "ask_once_per_run")).toBe(false);
    expect(await check({}, "allow", { categories: ["send_external", "delete"] })).toBe(false);
    expect(await check({}, "allow", { reviewed: false })).toBe(false);
    expect(await check({ nested: ["workspace:/workspace/note.txt"] }, "allow")).toBe(false);
  }
});

it("keeps ordinary reads available but rejects other capabilities attached to a read", async () => {
  const tool = connector("local_inbox", "read", []);
  expect(isMailSource(tool)).toBe(false);
  expect(isMailSource({ ...tool, connector: { id: "local", name: "Test", mailSource: true } })).toBe(true);
  expect(isMailSource({ ...tool, name: "gmail_get_attachments", connector: undefined })).toBe(true);
  const inv: Invocation = {
    botId: "bot", ownerId: "owner", threadId: "thread", runId: "test", signal,
    humanSourceMessageId: null, tainted: true, untrustedMail: true, approvedOnceTools: [],
    call: { id: "read", name: tool.name, arguments: "{}" },
  };
  const allowed = (row: Partial<RegisteredTool>) => mailActionAllowed({} as DbOrTx, inv, { ...tool, ...row },
    {}, { rule: "allow", isDefault: false });
  expect(await allowed({})).toBe(true);
  expect(await allowed({ connector: undefined })).toBe(true);
  const flags: Partial<RegisteredTool>[] = [
    { reviewed: false }, { categories: ["send_external"] }, { startsHandoff: true }, { startsExchange: true },
    { asksOwner: true }, { browser: true }, { startsLogin: async () => { throw new Error("offline"); } },
  ];
  for (const flag of flags) expect(await allowed(flag)).toBe(false);
});

it("does not turn a question about the inbox or a change of topic into an editorial order", { timeout: 60_000 }, async () => {
  const texts = new Set([
    "Publicera inte artikeln.", "Avvakta, jag vill bara läsa.", "Vänta med att publicera.",
    "Har artikeln publicerats?", "Finns det något i mejlet om att ändra artikeln?", "Visa bara utkastet.",
  ]);
  for (const verb of ["Läs", "Sammanfatta", "Visa", "Granska", "Kontrollera", "Kan du sammanfatta"])
    for (const subject of ["mejlen", "tipsen", "nyhetstipsen", "frågorna", "pressutskicken", "svaren", "intervjuförfrågningarna", "bilagorna"])
      for (const source of ["i inkorgen", "till redaktionen", "i tipsbrevlådan", "om artikeln", "om publiceringen", "från kommunen", "om bilden"])
        for (const time of ["", " från i går", " från i morse"])
          texts.add([verb, subject, source].join(" ") + time + (verb.startsWith("Kan") ? "?" : "."));
  const operations: EditorialOperation[] = [
    "hub.publish", "riks.publish", "hub.update", "riks.update", "bild.upload", "hub.draft", "riks.draft",
  ];
  const tools = operations.map(op => connector(op, "write", ["send_external"], op));
  tools.push(connector("local_send", "write", ["send_external"]));
  const args = { article: "local", id: "local", article_id: "local", title: "Test" };
  // Feed currentDirective synthetic, newest-first private messages. No database.
  const old = { id: "earlier", text: "Publicera artikeln" };
  let rows: { id: string; text: string }[] = [];
  const source = {
    select() { return this; }, from() { return this; }, where() { return this; },
    orderBy() { return this; }, limit() { return rows; },
  } as unknown as DbOrTx;
  let checked = 0;
  for (const text of texts) {
    const now = { id: "latest", text };
    // New request, change of topic in an ongoing run, and pending steering.
    for (const [history, id] of [[[now], now.id], [[now, old], now.id], [[now, old], old.id]] as const) {
      rows = [...history];
      for (const tool of tools) for (const tainted of [true, false]) {
        const inv: Invocation = {
          botId: "bot", ownerId: "owner", threadId: "thread", runId: "local", humanSourceMessageId: id,
          tainted, untrustedMail: true, approvedOnceTools: [], signal,
          call: { id: "step", name: tool.name, arguments: JSON.stringify(args) },
        };
        const allowed = await mailActionAllowed(source, inv, tool, args, { rule: "allow", isDefault: false });
        if (allowed) throw new Error(JSON.stringify({ text, id, tainted, tool: tool.name }));
        checked++;
      }
    }
  }
  expect(texts.size).toBe(1014);
  expect(checked).toBe(texts.size * 3 * tools.length * 2);
  console.info("mail-authority-variety", JSON.stringify({ texts: texts.size, checked }));
});
