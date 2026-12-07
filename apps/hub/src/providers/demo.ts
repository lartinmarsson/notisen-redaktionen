import { sleep } from "../lib/time.js";
import { TOOL_RESULT_CLOSE } from "../gateway/wrap.js";
import { unstampMessages } from "../engine/stamps.js";
import {
  type ChatMessage,
  estimateMessagesTokens,
  estimateTokens,
  type ModelProvider,
  type ModelRequest,
  type ModelToolCall,
  type ModelTurn,
  type ToolSpec,
} from "./types.js";

/**
 * The built-in demo model ("Demo (utan nyckel)"): no AI, but it streams Swedish replies and
 * turns simple phrases into real tool calls so the whole product can be tried without keys.
 */
export class DemoProvider implements ModelProvider {
  constructor(private readonly chunkDelayMs = 25) {}

  async streamTurn(request: ModelRequest): Promise<ModelTurn> {
    // The hub's time stamps on the person's messages are not part of the commands the demo understands.
    const req = { ...request, messages: unstampMessages(request.messages) };
    const last = req.messages.at(-1);
    const group = groupInfo(req.messages);
    let turn: { text: string; toolCalls: ModelToolCall[] };
    const firstUser = req.messages.find((m) => m.role === "user");
    if (firstUser?.role === "user" && firstUser.content.startsWith("[Veckoreflektion ")) {
      // The weekly reflection (L-04): one proposal of each kind, then a summary.
      turn = demoReflection(firstUser.content, req.messages, req.tools);
    } else if (last?.role === "tool" && afterDemoSearch(req.messages)) {
      // M7 step B: "använd <verktyg>" in search mode: the search has run, now the tool itself.
      turn = afterDemoSearch(req.messages)!(req.tools);
    } else if (last?.role === "tool") {
      turn = { text: replyToToolResult(req.messages), toolCalls: [] };
      if (group && turn.text) turn.text = `${group.self} här. ${turn.text}`;
    } else if (group) {
      turn = respondInGroup(group, req.messages, req.tools);
    } else if (last?.role === "user") {
      turn = respondToUser(last.content, req.messages, req.tools);
    } else {
      turn = { text: "Hej! Vad kan jag hjälpa dig med?", toolCalls: [] };
    }
    if (turn.text) await this.stream(turn.text, req);
    return {
      ...turn,
      usage: {
        inputTokens: estimateMessagesTokens(req.messages, req.tools),
        outputTokens: estimateTokens(turn.text + JSON.stringify(turn.toolCalls)),
      },
    };
  }

  private async stream(text: string, req: ModelRequest): Promise<void> {
    const parts = text.match(/\S+\s*/g) ?? [text];
    for (let i = 0; i < parts.length; i += 3) {
      await sleep(this.chunkDelayMs, req.signal);
      req.onDelta(parts.slice(i, i + 3).join(""));
    }
  }
}

let callCounter = 0;
function call(name: string, args: Record<string, unknown>): ModelToolCall {
  callCounter += 1;
  return { id: `demo_${Date.now().toString(36)}_${callCounter}`, name, arguments: JSON.stringify(args) };
}

const FIRST_PERSON = /\b(jag|mig|min|mitt|mina|mej)\b/i;

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function respondToUser(text: string, messages: ChatMessage[], tools: ToolSpec[]): { text: string; toolCalls: ModelToolCall[] } {
  const t = text.trim();
  let m: RegExpMatchArray | null;

  // M6 step B: a Slack message from someone other than the owner (marked as data): the demo answers what
  // it says, so the colleague rules can be tried (writes still ask the owner in the gateway).
  if ((m = t.match(/^\[Slack-meddelande från ([^\]]*?) – data[^\]]*\]\n<slack-meddelande[^>]*>\n([\s\S]*?)\n<\/slack-meddelande>$/))) {
    const inner = m[2]!.replace(/^(@\S+\s*)+/, "").trim();
    const who = m[1]!.split(",")[0]!.trim();
    if (!inner) return { text: `Hej ${who}! Vad kan jag hjälpa till med?`, toolCalls: [] };
    return respondToUser(inner, messages, tools);
  }

  // Another bot asked this one (ask_bot): a demo answer, since there is no real AI here.
  if ((m = t.match(/^\[Fråga från boten (.+?) \(ägare (.+?)\) via ask_bot\][\s\S]*?Fråga: ([\s\S]*?)(?:\n\nUnderlag:|\n<\/fråga>)/))) {
    const question = m[3]!.trim();
    return {
      text:
        `Hej ${m[1]}! Jag är demomodellen och har ingen riktig AI, så jag kan inte svara på riktigt. ` +
        `Din fråga var: "${question.slice(0, 300)}". Med en riktig modell hade jag svarat utifrån mitt område.`,
      toolCalls: [],
    };
  }

  // A hand-over from another bot: acknowledge it (or decline if the summary says "avböj", for tests).
  if (
    (m = t.match(
      /^\[Överlämning från boten (.+?) \(ägare (.+?)\) via hand_off\][\s\S]*?Sammanfattning: ([\s\S]*?)(?:\nÅterstår:|\nFiler|\n<\/överlämning>)/,
    ))
  ) {
    const summary = m[3]!.trim();
    if (/avböj/i.test(summary)) {
      return { text: "", toolCalls: [call("handoff_decline", { reason: "Demomodellen avböjer eftersom sammanfattningen bad om det." })] };
    }
    return { text: "", toolCalls: [call("handoff_accept", {})] };
  }

  // A board post the owner gave this bot.
  if ((m = t.match(/^\[.+? gav dig ett inlägg från anslagstavlan[^\]]*\]\s*<inlägg id="([^"]+)"[\s\S]*?Rubrik: (.*)/))) {
    return {
      text:
        `Jag har fått inlägget "${m[2]!.trim()}" från anslagstavlan. Jag är demomodellen och har ingen riktig AI, ` +
        `men med en riktig modell hade jag tagit hand om det nu och markerat det klart med board_done.`,
      toolCalls: [],
    };
  }

  // Self-check (L-01): the review fails when the task asked for it ("underkänn"), so the
  // correction round a tier up can be tried without a key.
  if (t.startsWith("[Självgranskning av ett utkast]")) {
    const task = t.slice(t.indexOf("<uppgift>"), t.indexOf("</uppgift>"));
    // Step D: a problem quotes a sentence of the draft exactly (here its first line) and has a kind.
    const draft = t.slice(t.indexOf("<utkast>") + "<utkast>".length, t.lastIndexOf("</utkast>")).trim();
    const quote = draft.split("\n")[0]!.trim();
    return /underkänn/i.test(task) && quote
      ? {
          text: JSON.stringify({
            ok: false,
            problems: [{ quote, kind: "fact", problem: "Demo: uppgiften bad granskningen att underkänna utkastet." }],
          }),
          toolCalls: [],
        }
      : { text: '{"ok": true}', toolCalls: [] };
  }
  // The independent review (L-02): approves, unless the task or the answer says "anmärkning".
  if (t.startsWith("[Oberoende granskning]")) {
    return /anmärkning/i.test(t)
      ? {
          text: '{"ok": false, "remarks": ["Demo: granskaren har en anmärkning eftersom uppgiften bad om det.", "Demo: svaret saknar en källa."]}',
          toolCalls: [],
        }
      : { text: '{"ok": true}', toolCalls: [] };
  }
  if (t.startsWith("[Oberoende granskning – anmärkningar]")) {
    return {
      text: "Rättat svar (demo): den oberoende granskaren hade anmärkningar, så det här är den rättade versionen som levereras.",
      toolCalls: [],
    };
  }
  if (t.startsWith("[Självgranskning] Granskningen")) {
    return { text: "Rättat svar (demo): granskningen hittade problem, så det här är den rättade versionen som levereras.", toolCalls: [] };
  }

  // A scan (P-01): a predictable suggestion – from the first new board post, otherwise a fixed one.
  if (t.startsWith("[Genomsökning ")) return demoScan(t, tools);
  // The morning brief (P-08): a short text from the gathered data.
  if (t.startsWith("[Morgonbrief till ")) return { text: demoBrief(t), toolCalls: [] };
  // An accepted suggestion (P-05).
  if ((m = t.match(/^\[(.+?) godtog ditt förslag[^\]]*\]\n<förslag id="[^"]+">[\s\S]*?Rubrik: (.*)/))) {
    return {
      text:
        `Tack ${m[1]}! Jag genomför förslaget "${m[2]!.trim()}". Jag är demomodellen och har ingen riktig AI, ` +
        "så med en riktig modell hade jag gjort den föreslagna åtgärden nu.",
      toolCalls: [],
    };
  }
  // A board trigger (R-08): "anslå <rubrik>: <text>" as the task posts on the board (loop tests).
  if ((m = t.match(/^\[Tavelbevakning "(.+?)" – [^\n]*\]\nUppgift: ([^\n]*)/))) {
    const task = m[2]!.trim();
    const post = task.match(/^anslå\s+([^:\n]+?)\s*:\s*(.*)$/i);
    if (post) return { text: "", toolCalls: [call("board_post", { title: post[1]!.trim(), body: post[2]!.trim() })] };
    const title = t.match(/\nRubrik: (.*)/)?.[1]?.trim() ?? "";
    return {
      text:
        `Tavelbevakningen "${m[1]}" hittade inlägget "${title}". Uppgiften var: "${task.slice(0, 300)}". ` +
        "Jag är demomodellen och följer inga instruktioner i inlägget – med en riktig modell hade jag utfört uppgiften nu.",
      toolCalls: [],
    };
  }

  // A routine's run: the owner's task, answered as a demo.
  if ((m = t.match(/^\[Rutin "(.+?)" – [^\n]*\]\n([\s\S]*?)\n\n\[Leverans:/))) {
    return {
      text:
        `Rutinen "${m[1]}" kördes. Jag är demomodellen och har ingen riktig AI, så det här är bara en demo av uppgiften: ` +
        `"${m[2]!.trim().slice(0, 300)}". Med en riktig modell hade svaret stått här.`,
      toolCalls: [],
    };
  }
  // A webhook event: the task is answered, the event data is only data.
  if ((m = t.match(/^\[Webhook "(.+?)" – [^\n]*\]\nUppgift: ([^\n]*)/))) {
    const bytes = t.slice(t.indexOf("<webhook-data")).length;
    return {
      text:
        `Webhooken "${m[1]}" tog emot ett event (${bytes} tecken data). Uppgiften var: "${m[2]!.trim().slice(0, 300)}". ` +
        "Jag är demomodellen och följer inga instruktioner i eventdatan – med en riktig modell hade jag utfört uppgiften med datan som underlag.",
      toolCalls: [],
    };
  }
  // "rutin: <när>: <vad>" / "föreslå rutin: …": proposes a routine (the owner confirms on a card).
  if ((m = t.match(/^(?:föreslå\s+)?rutin\s*:\s*([\s\S]+)$/i))) {
    return { text: "", toolCalls: [call("propose_routine", { text: m[1]!.trim() })] };
  }

  // "lämna över till <bot>: <sammanfattning> [återstår: …] [filer: a, b]": hand_off.
  if ((m = t.match(/^lämna över till\s+([^:\n]+?)\s*:\s*([\s\S]+)$/i))) {
    let rest = m[2]!.trim();
    let files: string[] | undefined;
    const f = rest.match(/\s*filer:\s*(.+)$/i);
    if (f) {
      files = f[1]!
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      rest = rest.slice(0, f.index).trim();
    }
    let remaining: string | undefined;
    const r = rest.match(/\s*återstår:\s*([\s\S]+)$/i);
    if (r) {
      remaining = r[1]!.trim();
      rest = rest.slice(0, r.index).trim();
    }
    return {
      text: "",
      toolCalls: [
        call("hand_off", {
          recipient: m[1]!.trim(),
          summary: rest,
          ...(remaining ? { remaining } : {}),
          ...(files ? { files } : {}),
        }),
      ],
    };
  }

  // The board: "anslå <rubrik>: <text>", "läs tavlan", "ta inlägg <id>",
  // "kommentera inlägg <id>: <text>", "klart inlägg <id>: <resultat>".
  if ((m = t.match(/^anslå\s+([^:\n]+?)\s*:\s*([\s\S]*)$/i))) {
    return { text: "", toolCalls: [call("board_post", { title: m[1]!.trim(), body: m[2]!.trim() })] };
  }
  if (/^läs (?:anslags)?tavlan/i.test(t)) return { text: "", toolCalls: [call("board_read", {})] };
  if ((m = t.match(/^ta inlägg(?:et)?\s+([0-9a-f-]{36})/i))) {
    return { text: "", toolCalls: [call("board_take", { id: m[1]! })] };
  }
  if ((m = t.match(/^kommentera inlägg(?:et)?\s+([0-9a-f-]{36})\s*:\s*([\s\S]+)$/i))) {
    return { text: "", toolCalls: [call("board_comment", { id: m[1]!, text: m[2]!.trim() })] };
  }
  if ((m = t.match(/^klart inlägg(?:et)?\s+([0-9a-f-]{36})\s*:\s*([\s\S]+)$/i))) {
    return { text: "", toolCalls: [call("board_done", { id: m[1]!, result: m[2]!.trim() })] };
  }

  // "fråga <bot>: <fråga>": asks another bot in the team (ask_bot).
  if ((m = t.match(/^fråga\s+([^:\n]+?)\s*:\s*([\s\S]+)$/i))) {
    return { text: "", toolCalls: [call("ask_bot", { recipient: m[1]!.trim(), question: m[2]!.trim() })] };
  }

  // Milestone 5, step B. "kör kod: <js>": run_code (checked early: the code may contain other trigger words).
  if ((m = t.match(/^kör kod\s*:\s*([\s\S]+)$/i))) {
    return { text: "", toolCalls: [call("run_code", { code: m[1]!.trim() })] };
  }
  // "använd färdigheten <namn>": use_skill.
  if ((m = t.match(/^använd färdighet(?:en)?\s+"?(.+?)"?[.!]*$/i))) {
    return { text: "", toolCalls: [call("use_skill", { name: m[1]!.trim() })] };
  }
  // "föreslå färdighet <namn>: steg 1; steg 2 [krav: a; b] [fråga först: verktyg, verktyg]": propose_skill.
  if ((m = t.match(/^föreslå färdighet\s+([^:\n]+?)\s*:\s*([\s\S]+)$/i))) {
    let rest = m[2]!.trim();
    let askTools: string[] = [];
    let requirements: string[] = [];
    const ask = rest.match(/\s*fråga först:\s*(.+)$/i);
    if (ask) {
      askTools = ask[1]!.split(/[,\s]+/).filter(Boolean);
      rest = rest.slice(0, ask.index).trim();
    }
    const req = rest.match(/\s*krav:\s*(.+)$/i);
    if (req) {
      requirements = req[1]!
        .split(";")
        .map((x) => x.trim())
        .filter(Boolean);
      rest = rest.slice(0, req.index).trim();
    }
    const steps = rest
      .split(";")
      .map((x) => x.trim())
      .filter(Boolean);
    const name = m[1]!.trim();
    return {
      text: "",
      toolCalls: [call("propose_skill", { name, description: `När du vill: ${name.toLowerCase()}`, steps, requirements, askTools })],
    };
  }
  // "dela fil <sökväg>": share_file.
  if ((m = t.match(/^dela fil(?:en)?\s+(\S+)/i))) {
    return { text: "", toolCalls: [call("share_file", { path: m[1]! })] };
  }

  // "använd <verktyg> {json}" / "anropa <verktyg> {json}": calls any tool the bot is offered,
  // e.g. a connector tool (slug__tool). Checked first: the JSON may contain other trigger words.
  if ((m = t.match(/^(?:använd|anropa)\s+([^\s{]+)\s*([\s\S]*)$/i))) {
    return callNamedTool(m[1]!, m[2]!.trim(), tools);
  }

  if ((m = t.match(/^kom ihåg(?:\s+att)?\s+(.+)$/is))) {
    const fact = m[1]!.trim().replace(/[.!]+$/, "");
    const scope = FIRST_PERSON.test(fact) ? "user" : "bot";
    return { text: "", toolCalls: [call("remember", { text: capitalize(fact), scope })] };
  }
  if ((m = t.match(/^glöm(?:\s+bort)?(?:\s+att)?\s+(.+)$/is))) {
    const note = findNote(m[1]!, messages);
    if (!note) return { text: "Jag hittar inget sådant i mitt minne.", toolCalls: [] };
    return { text: "", toolCalls: [call("forget", { noteId: note })] };
  }
  // Milestone 5: the browser and the vault.
  if ((m = t.match(/^öppna\s+(https?:\/\/\S+|\S+\.\S+)/i))) {
    const url = /^https?:\/\//i.test(m[1]!) ? m[1]! : `https://${m[1]!}`;
    return { text: "", toolCalls: [call("browser_open", { url })] };
  }
  if (/^läs sidan\b/i.test(t)) return { text: "", toolCalls: [call("browser_read", {})] };
  if ((m = t.match(/^klicka(?:\s+på)?\s+((?:f\d+)?e\d+)\b/i))) return { text: "", toolCalls: [call("browser_click", { ref: m[1]! })] };
  if ((m = t.match(/^skriv\s+"([^"]*)"\s+i\s+((?:f\d+)?e\d+)(\s+och skicka)?/i))) {
    return { text: "", toolCalls: [call("browser_type", { ref: m[2]!, text: m[1]!, ...(m[3] ? { submit: true } : {}) })] };
  }
  if ((m = t.match(/^tryck\s+(Enter|Tab|Escape|PageDown|PageUp)\b/i))) {
    const key = ["Enter", "Tab", "Escape", "PageDown", "PageUp"].find((k) => k.toLowerCase() === m![1]!.toLowerCase())!;
    return { text: "", toolCalls: [call("browser_key", { key })] };
  }
  if (/^(?:gå\s+)?tillbaka\b/i.test(t)) return { text: "", toolCalls: [call("browser_back", {})] };
  if (/^(?:ta\s+en\s+)?skärmbild\b/i.test(t)) return { text: "", toolCalls: [call("browser_screenshot", {})] };
  if ((m = t.match(/^logga in åt mig\s*:?\s*(.*)$/is))) {
    return { text: "", toolCalls: [call("browser_request_login", { reason: m[1]!.trim() || "Sidan vill att du loggar in" })] };
  }
  if ((m = t.match(/^fyll i inloggning(?:en)?(?:\s+([0-9a-f-]{36}))?/i))) {
    return { text: "", toolCalls: [call("browser_fill_login", m[1] ? { login: m[1] } : {})] };
  }
  if ((m = t.match(/hämta\s+(\S+)/i))) {
    return { text: "", toolCalls: [call("web_fetch", { url: m[1]! })] };
  }
  if ((m = t.match(/mejla\s+(\S+@\S+?)[,:]?(?:\s+(.*))?$/is))) {
    const body = (m[2] ?? "").trim() || "Hej!";
    const subject = body
      .split(/\s+/)
      .slice(0, 6)
      .join(" ")
      .replace(/[.!?,]+$/, "");
    return {
      text: "",
      toolCalls: [call("send_email", { to: m[1]!, subject: capitalize(subject), body: capitalize(body) })],
    };
  }
  if ((m = t.match(/skriv fil\s+(\S+)(?:\s+(.*))?$/is))) {
    return { text: "", toolCalls: [call("write_file", { path: m[1]!, content: m[2] ?? "" })] };
  }
  if ((m = t.match(/radera fil\s+(\S+)/i))) {
    return { text: "", toolCalls: [call("delete_file", { path: m[1]! })] };
  }
  if ((m = t.match(/läs fil\s+(\S+)/i))) {
    return { text: "", toolCalls: [call("read_file", { path: m[1]! })] };
  }
  if (/lista filer/i.test(t)) return { text: "", toolCalls: [call("list_files", {})] };
  if (/vad är klockan|vilken dag är det/i.test(t)) {
    return { text: "", toolCalls: [call("get_current_time", {})] };
  }
  return {
    text:
      `Du skrev: "${t}". Jag är demomodellen och har ingen riktig AI, men jag kan prova verktygen: ` +
      `skriv till exempel "kom ihåg att …", "glöm …", "hämta https://…", "mejla namn@exempel.se …", ` +
      `"skriv fil anteckning.txt …", "radera fil anteckning.txt", "fråga <bot>: <fråga>", ` +
      `"lämna över till <bot>: <sammanfattning>", "anslå <rubrik>: <text>", "läs tavlan", "ta inlägg <id>", ` +
      `"rutin: varje fredag 15:00: <uppgift>", "kör kod: <javascript>", "dela fil <sökväg>", ` +
      `"föreslå färdighet <namn>: steg 1; steg 2 krav: …", "använd färdigheten <namn>" eller "använd <verktyg> {…}" ` +
      `(med självgranskning på "alltid" underkänns ett utkast när meddelandet innehåller "underkänn") ` +
      `för vilket verktyg som helst som boten har, till exempel en koppling.`,
    toolCalls: [],
  };
}

/** The demo scan: one suggestion per scan, from the first new board post if there is one. */
function demoScan(t: string, tools: ToolSpec[]): { text: string; toolCalls: ModelToolCall[] } {
  if (!tools.some((x) => x.name === "create_suggestion")) return { text: "Inget att föreslå.", toolCalls: [] };
  const post = t.match(/<inlägg id="([^"]+)"[^>]*>\nRubrik: (.*)/);
  if (post) {
    const title = post[2]!.trim();
    return {
      text: "",
      toolCalls: [
        call("create_suggestion", {
          title: `Ta hand om "${title}"`.slice(0, 200),
          why: "Ett nytt inlägg på anslagstavlan inom mitt område som ingen har tagit ännu.",
          sources: [{ title: `Anslagstavlan: ${title}`.slice(0, 300) }],
          action: "Jag tar inlägget och börjar arbeta med det.",
          urgent: /brådskande/i.test(title),
          boardPostId: post[1]!,
        }),
      ],
    };
  }
  return {
    text: "",
    toolCalls: [
      call("create_suggestion", {
        title: "Gå igenom läget inom mitt område",
        why: "Demomodellen har ingen riktig AI, så det här är ett exempel på hur ett förslag från en genomsökning ser ut.",
        sources: [{ title: "Demo: genomsökningen" }],
        action: "Jag sammanfattar läget och vad som borde göras härnäst.",
      }),
    ],
  };
}

/**
 * The demo reflection: one propose_improvement per kind, in order (routine, skill, instruction,
 * missing tool), then a short summary. A skill in the material is changed (a step added); with none, a
 * new skill is proposed. The hub may refuse a proposal (a repeat): the demo goes on with the next.
 */
function demoReflection(material: string, messages: ChatMessage[], tools: ToolSpec[]): { text: string; toolCalls: ModelToolCall[] } {
  const made = messages.filter((m) => m.role === "assistant" && m.toolCalls?.some((c) => c.name === "propose_improvement")).length;
  const runs = material.match(/^Uppdrag \((\d+)/m)?.[1] ?? "0";
  const firstRun = material.match(/\[run ([0-9a-f-]{36})\]/)?.[1];
  const runIds = firstRun ? [firstRun] : [];
  const can = tools.some((x) => x.name === "propose_improvement");
  if (!can || made >= 4) {
    const saved = messages.filter((m) => m.role === "tool" && m.content.includes("Förslaget är sparat")).length;
    return {
      text: `Demo: jag gick igenom veckans ${runs} uppdrag och lämnade ${saved} förbättringsförslag. Jag är demomodellen, så förslagen är exempel.`,
      toolCalls: [],
    };
  }
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const current = system.match(/\nInstruktioner från [^\n]*:\n([\s\S]*?)\n\nStående regler:/)?.[1]?.trim() ?? "";
  const skill = material.match(/\[skillId ([0-9a-f-]{36})\] "([^"]+)" \(version \d+[^)]*\): ([^\n]*)\n {2}Steg: ([^\n]*)(?:\n {2}Krav: ([^\n]*))?/);
  const proposals = [
    {
      title: "Veckosammanfattning på fredagar",
      reason: `Demo: veckan hade ${runs} uppdrag; en sammanfattning varje fredag gör det lättare att se vad som återstår.`,
      change: {
        kind: "routine",
        name: "Veckosammanfattning",
        task: "Sammanfatta veckans uppdrag och vad som återstår.",
        schedule: { kind: "weekly", days: [5], times: ["14:00"] },
      },
    },
    skill
      ? {
          title: `Lägg till källkontroll i "${skill[2]}"`,
          reason: "Demo: svar utan källor fick anmärkningar under veckan.",
          change: {
            kind: "skill",
            skillId: skill[1],
            name: skill[2],
            description: skill[3]!.replace(/ …$/, ""),
            steps: [...skill[4]!.split(/ (?=\d+\. )/).map((s) => s.replace(/^\d+\. /, "").trim()), "Kontrollera att varje påstående har en källa."],
            requirements: skill[5] ? skill[5].split("; ").map((s) => s.trim()) : [],
          },
        }
      : {
          title: "Ny färdighet: kontrollera källor",
          reason: "Demo: svar utan källor fick anmärkningar under veckan.",
          change: {
            kind: "skill",
            skillId: null,
            name: "Kontrollera källor",
            description: "När ett svar bygger på uppgifter från webben eller filer",
            steps: ["Lista varje påstående i svaret.", "Kontrollera att varje påstående har en källa med länk."],
            requirements: ["Varje påstående har en källa."],
          },
        },
    {
      title: "Hänvisa alltid till källor",
      reason: "Demo: ägaren och granskaren saknade källor i svaren.",
      change: { kind: "instruction", after: `${current ? `${current}\n` : ""}Hänvisa alltid till dina källor med länk.` },
    },
    {
      title: "Koppling till kalendern",
      reason: "Demo: flera uppdrag gällde möten som jag inte kunde se.",
      change: { kind: "missing_tool", tool: "Kalender", why: "För att kunna se och föreslå mötestider." },
    },
  ];
  const p = proposals[made]!;
  return { text: "", toolCalls: [call("propose_improvement", { ...p, runIds })] };
}

/** The demo brief: counts from the hub's gathered data. */
function demoBrief(t: string): string {
  const start = t.indexOf("\n{");
  const end = t.lastIndexOf("\n</underlag>");
  let data: {
    bots?: { name: string; suggestions: unknown[]; completed: unknown[]; failed: unknown[]; routineResults: unknown[] }[];
    openApprovals?: unknown[];
    todaysRoutines?: { name: string; botName: string }[];
  } = {};
  try {
    data = JSON.parse(t.slice(start + 1, end));
  } catch {
    // keep the defaults
  }
  const lines = ["God morgon! Här är din morgonbrief (demo)."];
  for (const b of data.bots ?? []) {
    const parts = [
      b.suggestions.length ? `${b.suggestions.length} nya förslag` : null,
      b.completed.length ? `${b.completed.length} klara uppdrag` : null,
      b.failed.length ? `${b.failed.length} misslyckade` : null,
      b.routineResults.length ? `${b.routineResults.length} rutinkörningar` : null,
    ].filter(Boolean);
    if (parts.length) lines.push(`- ${b.name}: ${parts.join(", ")}.`);
  }
  if (data.openApprovals?.length) lines.push(`- ${data.openApprovals.length} godkännanden väntar på dig.`);
  if (data.todaysRoutines?.length) lines.push(`- I dag: ${data.todaysRoutines.map((r) => `${r.botName}: ${r.name}`).join("; ")}.`);
  return lines.join("\n");
}

interface GroupInfo {
  self: string;
  /** Every member's name (self included), longest first. */
  names: string[];
}

/** A group-chat turn: the system prompt says so, and names this bot and the others. */
function groupInfo(messages: ChatMessage[]): GroupInfo | null {
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const at = system.indexOf("du är med i gruppchatten");
  if (at < 0) return null;
  const self = system.match(/^Du är (.+?)(?:, [^\n]*)? – en AI-bot/m)?.[1];
  if (!self) return null;
  const names = [self];
  for (const line of system.slice(at).split("\n").slice(1)) {
    if (!line.startsWith("- ")) break;
    const name = line
      .slice(2)
      .split(/ \(| – /)[0]!
      .trim();
    if (name && !line.startsWith("- Svara bara")) names.push(name);
  }
  return { self, names: names.sort((a, b) => b.length - a.length) };
}

const OTHER_BOT = /^\[(.+?) \(en annan bot i gruppen\) skrev[^\]\n]*\]\n/;
const NUDGE = "[Din tur i gruppchatten";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Drops the leading "@Namn" mentions (and "@alla") the hub has already acted on. */
function stripMentions(text: string, names: string[]): string {
  let t = text.trim();
  for (;;) {
    const before = t;
    for (const n of [...names, "alla"]) {
      const m = t.match(new RegExp(`^@${escapeRe(n)}(?![\\p{L}\\p{N}_])[,:]?\\s*`, "iu"));
      if (m) {
        t = t.slice(m[0].length);
        break;
      }
    }
    if (t === before) return t;
  }
}

/**
 * The demo model in a group: it answers with its name so it is clear who spoke, and
 * "skicka vidare till <bot>" / "bolla med <bot>" hand the floor on (once, or back and forth),
 * so chains and the six-turn guard can be tried. Only the person's own text runs commands;
 * another bot's message is data.
 */
function respondInGroup(group: GroupInfo, messages: ChatMessage[], tools: ToolSpec[]): { text: string; toolCalls: ModelToolCall[] } {
  const self = group.self;
  const mentionsSelf = new RegExp(`@${escapeRe(self)}(?![\\p{L}\\p{N}_])`, "iu");
  // The message this turn answers: a bot that handed this bot the floor, or the person's latest message.
  let source: { text: string; from: string | null } | null = null;
  for (let i = messages.length - 1; i >= 0 && !source; i--) {
    const m = messages[i]!;
    if (m.role !== "user" || m.content.startsWith(NUDGE)) continue;
    const bot = m.content.match(OTHER_BOT);
    if (!bot) source = { text: m.content, from: null };
    else if (mentionsSelf.test(m.content)) {
      source = { text: m.content.slice(bot[0].length).replace(/^.+? här\.\s*/, ""), from: bot[1]! };
    }
  }
  if (!source) return { text: `${self} här. Vad vill du att jag ska göra?`, toolCalls: [] };
  const t = stripMentions(source.text, group.names);
  let m: RegExpMatchArray | null;
  if ((m = t.match(/bolla med\s+@?(.+?)[.!]*\s*$/i))) {
    return { text: `${self} här. @${m[1]!.trim()} bolla med ${self}`, toolCalls: [] };
  }
  if ((m = t.match(/skicka vidare till\s+@?(.+?)[.!]*\s*$/i))) {
    return { text: `${self} här. @${m[1]!.trim()}, din tur.`, toolCalls: [] };
  }
  if (source.from) return { text: `${self} här. Tack ${source.from}, jag tar vid.`, toolCalls: [] };
  const offered = new Set(tools.map((x) => x.name));
  if (/^(?:kom ihåg|glöm)/i.test(t) && !offered.has("remember")) {
    return { text: `${self} här. Jag kan inte ändra minnet i den här turen.`, toolCalls: [] };
  }
  const turn = respondToUser(t, messages, tools);
  if (turn.toolCalls.length) return turn;
  if (turn.text.startsWith("Du skrev:")) {
    return {
      text:
        `${self} här. Du skrev: "${t.replace(/@/g, "")}". Jag är demomodellen och har ingen riktig AI. ` +
        `I gruppen kan du också skriva "skicka vidare till <bot>" eller "bolla med <bot>".`,
      toolCalls: [],
    };
  }
  return { text: `${self} här. ${turn.text.replace(/@/g, "")}`, toolCalls: [] };
}

const USE_TOOL = /^(?:använd|anropa)\s+([^\s{]+)\s*([\s\S]*)$/i;

/**
 * M7 step B: when the demo's latest call was search_tools for a "använd <verktyg>" message, the
 * follow-up: call the tool, now among the tools found. Null otherwise (also after the tool itself ran).
 */
function afterDemoSearch(messages: ChatMessage[]): ((tools: ToolSpec[]) => { text: string; toolCalls: ModelToolCall[] }) | null {
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const calls = lastAssistant?.role === "assistant" ? (lastAssistant.toolCalls ?? []) : [];
  if (calls.length !== 1 || calls[0]!.name !== "search_tools") return null;
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const m = lastUser?.role === "user" ? lastUser.content.trim().match(USE_TOOL) : null;
  if (!m) return null;
  return (tools) => callNamedTool(m[1]!, m[2]!.trim(), tools, false);
}

function callNamedTool(name: string, rawArgs: string, tools: ToolSpec[], search = true): { text: string; toolCalls: ModelToolCall[] } {
  const names = tools.map((x) => x.name);
  // The exact model-facing name, or a connector tool's own name when only one tool has it.
  let tool = names.find((n) => n === name);
  if (!tool) {
    const bySuffix = names.filter((n) => n.endsWith(`__${name}`));
    if (bySuffix.length === 1) tool = bySuffix[0];
  }
  // M7 step B: connector tools are loaded on demand: search for it first (the next turn calls it).
  if (!tool && search && names.includes("search_tools")) {
    const query = name.includes("__") ? name.split("__").slice(1).join(" ") : name;
    return { text: "", toolCalls: [call("search_tools", { query })] };
  }
  if (!tool) {
    const list = names.length ? names.join(", ") : "inga";
    return { text: `Verktyget ${name} är inte tillgängligt för den här boten. Tillgängliga verktyg: ${list}.`, toolCalls: [] };
  }
  let args: unknown = {};
  if (rawArgs) {
    try {
      args = JSON.parse(rawArgs);
    } catch (err) {
      return {
        text: `Argumenten till ${tool} är inte giltig JSON (${(err as Error).message}). Skriv till exempel: använd ${tool} {"text": "Hej"}`,
        toolCalls: [],
      };
    }
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return { text: `Argumenten till ${tool} ska vara ett JSON-objekt, till exempel {"text": "Hej"}.`, toolCalls: [] };
    }
  }
  return { text: "", toolCalls: [call(tool, args as Record<string, unknown>)] };
}

/** Finds the memory note in the system prompt whose text best matches the words given. */
function findNote(query: string, messages: ChatMessage[]): string | null {
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const words = query
    .toLowerCase()
    .split(/\W+/u)
    .filter((w) => w.length > 2);
  let best: { id: string; score: number } | null = null;
  for (const line of system.split("\n")) {
    const m = line.match(/\[id: ([0-9a-f-]{36})\]\s*(.*)$/i);
    if (!m) continue;
    const text = m[2]!.toLowerCase();
    const score = words.filter((w) => text.includes(w)).length;
    if (score > 0 && (!best || score > best.score)) best = { id: m[1]!, score };
  }
  return best?.id ?? null;
}

function toolResultText(content: string): string {
  return content
    .split("\n")
    .filter((l) => !l.startsWith("<verktygsresultat") && !l.startsWith(TOOL_RESULT_CLOSE) && !l.startsWith("OBS:"))
    .join("\n")
    .trim();
}

function replyToToolResult(messages: ChatMessage[]): string {
  let i = messages.length - 1;
  const results: { toolCallId: string; content: string }[] = [];
  for (; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "tool") break;
    results.unshift({ toolCallId: m.toolCallId, content: m.content });
  }
  const before = messages[i];
  const calls = before?.role === "assistant" ? (before.toolCalls ?? []) : [];
  return results
    .map(({ toolCallId, content }) => {
      const name = calls.find((c) => c.id === toolCallId)?.name ?? "";
      const inner = toolResultText(content);
      if (/nekade/i.test(inner)) return "Okej, då låter jag bli.";
      if (/^Fel:/.test(inner) || /spärrad/i.test(inner)) return `Det gick inte: ${inner.replace(/^Fel:\s*/, "")}`;
      switch (name) {
        case "remember":
          return "Det har jag lagt på minnet.";
        case "forget":
          return "Det har jag glömt nu.";
        case "ask_bot":
        case "hand_off":
          return inner;
        case "handoff_accept": {
          const turn = messages.find((x) => x.role === "user" && x.content?.startsWith("[Överlämning från boten"));
          const sm = turn?.role === "user" ? turn.content.match(/^\[Överlämning från boten (.+?) \(ägare/) : null;
          return (
            `Jag har tagit över uppgiften${sm ? ` från ${sm[1]}` : ""}. Jag är demomodellen och har ingen riktig AI, ` +
            "men med en riktig modell hade jag börjat arbeta med den nu."
          );
        }
        case "create_suggestion":
          return inner.startsWith("Förslaget är sparat") ? "Jag har lagt ett förslag till dig." : inner;
        case "board_read":
          return `Det här står på anslagstavlan:\n\n${inner.slice(0, 1500)}`;
        case "board_post":
        case "board_take":
        case "board_comment":
        case "board_done":
          return inner;
        case "web_fetch":
          return `Här är början av sidan:\n\n${inner.slice(0, 500)}`;
        case "browser_read":
          return `Så här ser sidan ut:\n\n${inner.slice(0, 1500)}`;
        case "browser_request_login":
          return inner.startsWith("Ägaren har loggat in") ? "Tack! Du är inloggad, jag fortsätter." : inner;
        default:
          if (name.includes("__")) return `Klart, ${name} svarade:\n\n${inner.slice(0, 500)}`;
          return `Klart. ${inner.slice(0, 500)}`;
      }
    })
    .join("\n\n");
}
