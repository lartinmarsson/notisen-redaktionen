import { sleep } from "../../src/lib/time.js";
import { type ChatMessage, type ModelProvider, type ModelRequest, type ModelTurn, ProviderError, type ToolSpec } from "../../src/providers/types.js";

export interface ScriptTurn {
  /** Text streamed as these chunks (or as one chunk if `text` is given). */
  chunks?: string[];
  text?: string;
  toolCalls?: { name: string; args: Record<string, unknown>; id?: string }[];
  /** null = provider reports no usage. Default: 100 in / 20 out. */
  usage?: { inputTokens: number; outputTokens: number } | null;
  /** Delay before each chunk. */
  delayMs?: number;
  /** After streaming the chunks, wait until aborted (simulates a slow model). */
  hang?: boolean;
  /** The finish_reason reported (e.g. "length"). */
  finishReason?: string;
  /** Fail the call with this error (after streaming the chunks). */
  error?: ProviderError;
}

export type ScriptStep = ScriptTurn | ((messages: ChatMessage[]) => ScriptTurn);

/** A model whose turns are dictated by the test. Records every request it received. */
export class ScriptedProvider implements ModelProvider {
  private queue: ScriptStep[] = [];
  readonly requests: ChatMessage[][] = [];
  /** Names of the tools offered with each request. */
  readonly offered: string[][] = [];
  /** The full tool specs offered with each request (name, description, parameters). */
  readonly offeredSpecs: ToolSpec[][] = [];
  /** The model name of each request ("scripted", or another "scripted-…" test model). */
  readonly models: string[] = [];
  /** The reasoning effort sent with each request (undefined: none). */
  readonly efforts: (string | undefined)[] = [];
  private counter = 0;

  push(...steps: ScriptStep[]): void {
    this.queue.push(...steps);
  }

  reset(): void {
    this.queue = [];
    this.requests.length = 0;
    this.offered.length = 0;
    this.offeredSpecs.length = 0;
    this.models.length = 0;
    this.efforts.length = 0;
  }

  /** Tool names offered with the latest request. */
  lastTools(): string[] {
    return this.offered.at(-1) ?? [];
  }

  get remaining(): number {
    return this.queue.length;
  }

  async streamTurn(req: ModelRequest): Promise<ModelTurn> {
    this.requests.push(structuredClone(req.messages));
    this.models.push(req.model);
    this.efforts.push(req.reasoningEffort);
    this.offered.push((req.tools ?? []).map((t) => t.name));
    this.offeredSpecs.push(structuredClone(req.tools ?? []));
    const step = this.queue.shift() ?? { text: "OK." };
    const turn = typeof step === "function" ? step(req.messages) : step;
    const chunks = turn.chunks ?? (turn.text ? [turn.text] : []);
    let text = "";
    try {
      for (const c of chunks) {
        if (turn.delayMs) await sleep(turn.delayMs, req.signal);
        req.signal.throwIfAborted();
        text += c;
        req.onDelta(c);
      }
      if (turn.hang) await sleep(60_000, req.signal);
    } catch {
      throw new ProviderError("aborted", "Anropet avbröts.", text);
    }
    if (turn.error) throw new ProviderError(turn.error.kind, turn.error.message, text, turn.error.status, turn.error.retryAfterMs);
    return {
      text,
      toolCalls: (turn.toolCalls ?? []).map((c) => ({
        id: c.id ?? `call_${++this.counter}`,
        name: c.name,
        arguments: JSON.stringify(c.args),
      })),
      usage: turn.usage === undefined ? { inputTokens: 100, outputTokens: 20 } : turn.usage,
      ...(turn.finishReason ? { finishReason: turn.finishReason } : {}),
    };
  }
}
