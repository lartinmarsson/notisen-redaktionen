/** Provider-neutral chat format used by the engine. */
export interface ModelToolCall {
  id: string;
  name: string;
  /** Raw JSON string as produced by the model. */
  arguments: string;
}

export type ChatMessage =
  | { role: "system"; content: string }
  | {
      role: "user";
      content: string;
      /** Pictures a person attached to the message: workspace paths of `userId` (V-07); see `images`. */
      attachedImages?: { userId: string; paths: string[] };
      /** Filled in by the engine just before the call, only for models that take images (never stored). */
      images?: { mediaType: string; data: string; label: string }[];
    }
  | { role: "assistant"; content: string | null; toolCalls?: ModelToolCall[] }
  | {
      role: "tool";
      toolCallId: string;
      content: string;
      /** Server-derived outcome for compaction. Not a permission or connector-supplied prose. */
      checkpoint?: string;
      /** Screenshots (browser_screenshot) stored by id in the run's state; see `images`. */
      imageIds?: string[];
      /** Filled in by the engine just before the call, only for models that take images. */
      images?: { mediaType: string; data: string }[];
    };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  /** The provider's model name, e.g. "gpt-4.1". */
  model: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal: AbortSignal;
  /** Called with each text chunk as it arrives. */
  onDelta: (delta: string) => void;
  /** M6 step C: the model has prompt caching on (only an OpenRouter provider acts on it). */
  promptCache?: boolean;
  /**
   * Speed: how much the model should think before answering. Only sent when given; the engine gives it only
   * for a model whose admin setting (models.reasoning_effort) is set, since some models refuse the field.
   */
  reasoningEffort?: import("@redaktionen/shared").ReasoningEffort;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  /** M6 step C: input tokens read from the provider's prompt cache (part of inputTokens). */
  cachedInputTokens?: number;
  /** Input tokens written to the cache. */
  cacheWriteTokens?: number;
  /** What the provider says the call cost, in USD (OpenRouter's usage.cost). Used instead of the prices when given. */
  costUsd?: number;
}

export interface ModelTurn {
  text: string;
  toolCalls: ModelToolCall[];
  /** null when the provider did not report usage. */
  usage: ModelUsage | null;
  /** Speed: ms from the call's start to its first text or tool-call chunk; null/absent when not measured. */
  ttftMs?: number | null;
  /** The provider's finish_reason ("stop", "length", "tool_calls" …); absent when not reported. */
  finishReason?: string | null;
}

export interface ModelProvider {
  /** Streams one model turn. Throws ProviderError on failure (with any partial text). */
  streamTurn(req: ModelRequest): Promise<ModelTurn>;
}

/** stream_error: the provider reported an error inside a stream that began with HTTP 200 (e.g. "Overloaded"). */
export type ProviderErrorKind = "http" | "auth" | "network" | "stream_cut" | "stream_error" | "bad_response" | "aborted";

/** A model call failure. `message` is Swedish and shown to the user. */
export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly partialText = "",
    /** The HTTP status, for kind "http" / "auth" errors from the provider. */
    readonly status?: number,
    /** 429: how long the provider asked to wait (its Retry-After), in ms. */
    readonly retryAfterMs?: number,
    /** A structured model_cooldown from the upstream proxy, never inferred from prose. */
    readonly modelCooldown = false,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/**
 * True for a failure where another try (or the fallback model, B-07) may help: the provider could
 * not be reached, answered 5xx, limited the rate (429), cut the stream or reported an error in it.
 * (The caller retries only when nothing visible has been shown yet.)
 */
export function isTransientProviderError(err: unknown): err is ProviderError {
  if (!(err instanceof ProviderError)) return false;
  if (err.status !== undefined && err.status >= 400 && err.status < 500 && err.status !== 429) return false;
  if (err.kind === "network" || err.kind === "stream_cut" || err.kind === "stream_error") return true;
  return err.kind === "http" && err.status !== undefined && (err.status >= 500 || err.status === 429);
}

const CONTEXT_LENGTH =
  /context.{0,12}(length|window|limit)|maximum context|too many tokens|prompt is too long|input is too long|reduce the length|exceeds? the .{0,30}tokens?/i;

export function looksLikeContextLength(text: string): boolean {
  return CONTEXT_LENGTH.test(text);
}

/** HTTP 400/413 because the request is longer than the model's context. */
export function isContextLengthError(err: unknown): err is ProviderError {
  return err instanceof ProviderError && err.kind === "http" && (err.status === 400 || err.status === 413) && looksLikeContextLength(err.message);
}

/** Rough token estimate (≈4 characters per token) used when usage is missing. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(messages: ChatMessage[], tools: ToolSpec[] = []): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content ?? "").length + 8;
    if (m.role === "assistant" && m.toolCalls) {
      for (const c of m.toolCalls) chars += c.name.length + c.arguments.length;
    }
  }
  for (const t of tools) chars += JSON.stringify(t).length;
  return Math.ceil(chars / 4);
}
