import { wrapToolResult } from "../gateway/wrap.js";

/** Only ts and link come from the Slack envelope. text remains untrusted reader data. */
export type ReportInput = { ts: string; link: string; text: string };
type ReportPage = { valid: boolean; inputs: ReportInput[] };

const header = /^=== Message from [^\r\n]{1,512} \([UBW][A-Z0-9]{7,16}\) at (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) (CET|CEST|UTC|GMT) ===[ \t]*$/u;
const timestamp = /^Message TS: (\d{10}\.\d{6})$/u;
const maxChars = 8_000;

function message(block: string, channel: string): ReportInput | null {
  const [sender, meta, ...lines] = block.split("\n");
  const from = header.exec(sender ?? "");
  const ts = timestamp.exec(meta ?? "")?.[1];
  if (!from || !ts || !lines.length) return null;
  // Compare whole seconds without rounding Slack's microseconds to milliseconds.
  const offset = from[2] === "CEST" ? 7200 : from[2] === "CET" ? 3600 : 0;
  const at = new Date((Number(ts.slice(0, 10)) + offset) * 1000).toISOString();
  if (at.slice(0, 19).replace("T", " ") !== from[1]) return null;
  // Only strip Slack's own quote marker. A quoted "Message TS:" or permalink
  // can never start another report or change the address of this one.
  if (!lines.every(line => line === ">" || line.startsWith("> "))) return null;
  const text = lines.map(line => line.slice(2)).join("\n").trim();
  if (!text || text.length > maxChars || text.includes("\0")) return null;
  return { ts, text, link: "https://app.slack.com/archives/" + channel + "/p" + ts.replace(".", "") };
}

/** Caller binds the verified read tool to the owner's channel and time window.
 * A damaged page must not be used as evidence of an empty or complete window. */
export function reportPage(content: string, channel: string, tool: string): ReportPage {
  const bad = { valid: false, inputs: [] };
  if (!/^C[A-Z0-9]{8,15}$/u.test(channel) || !/^[a-zA-Z0-9_-]+__slack_read_channel$/u.test(tool) ||
      content.length > 256_000) return bad;
  let messages: string;
  try {
    const data = JSON.parse(content.split("\n")[2]!);
    if (typeof data?.messages !== "string" || typeof data.pagination_info !== "string" ||
        Object.keys(data).some(key => !["messages", "pagination_info", "owner_id", "owner_name"].includes(key)) ||
        wrapToolResult(tool, JSON.stringify(data)) !== content) return bad;
    messages = data.messages;
  } catch {
    return bad;
  }
  const prefix = "Channel: #error-reports (" + channel + ")\n\n";
  if (!messages.startsWith(prefix)) return bad;
  if (messages === prefix) return { valid: true, inputs: [] };
  const blocks = messages.slice(prefix.length).trimEnd().split(/\n\n(?==== Message from )/u);
  if (blocks.length > 100) return bad;
  const byTime = new Map<string, ReportInput | null>();
  let valid = true;
  for (const block of blocks) {
    const input = message(block, channel);
    if (!input) {
      valid = false;
      continue;
    }
    if (byTime.has(input.ts)) {
      if (byTime.get(input.ts)?.text !== input.text) {
        byTime.set(input.ts, null);
        valid = false;
      }
    } else byTime.set(input.ts, input);
  }
  return { valid, inputs: [...byTime.values()].filter(input => input !== null) };
}

export function reportInputs(content: string, channel: string, tool: string): ReportInput[] {
  return reportPage(content, channel, tool).inputs;
}
