/**
 * The model's maker (L-02, M6 step B). The independent review compares makers, not provider entries: one
 * OpenAI-compatible proxy (CLIProxy, OpenRouter) can serve models from several makers. The maker is what an
 * admin entered or the hub's guess from the model's name; the hub cannot verify it.
 */

/** OpenRouter-style prefixes ("anthropic/claude-…"). */
const PREFIXES: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  "x-ai": "xAI",
  xai: "xAI",
  google: "Google",
  mistralai: "Mistral",
  mistral: "Mistral",
  "meta-llama": "Meta",
  meta: "Meta",
  deepseek: "DeepSeek",
  "deepseek-ai": "DeepSeek",
  qwen: "Alibaba",
  alibaba: "Alibaba",
  cohere: "Cohere",
  microsoft: "Microsoft",
  moonshotai: "Moonshot",
  "z-ai": "Zhipu",
  zhipuai: "Zhipu",
  amazon: "Amazon",
};

/** By the start of the model's own name (after any "maker/" prefix). Order matters: the first match wins. */
const NAMES: [RegExp, string][] = [
  [/^claude/, "Anthropic"],
  [/^(gpt|chatgpt|o[1-9](?![0-9a-z])|o[1-9]-|davinci|babbage|text-embedding|dall-e|whisper|tts-|codex)/, "OpenAI"],
  [/^grok/, "xAI"],
  [/^(gemini|gemma|palm|bison|learnlm)/, "Google"],
  [/^(mistral|mixtral|codestral|ministral|pixtral|magistral|devstral|voxtral|open-mistral)/, "Mistral"],
  [/^(llama|meta-llama)/, "Meta"],
  [/^deepseek/, "DeepSeek"],
  [/^(qwen|qwq)/, "Alibaba"],
  [/^(command|c4ai|aya)/, "Cohere"],
  [/^phi-/, "Microsoft"],
  [/^(kimi|moonshot)/, "Moonshot"],
  [/^(glm|chatglm)/, "Zhipu"],
  [/^(amazon\.|nova-)/, "Amazon"],
];

/** The maker guessed from a model's name (the id the provider uses), or null when it cannot tell. */
export function guessVendor(name: string): string | null {
  let n = name.trim().toLowerCase();
  // Bedrock/Vertex-style ids: "us.anthropic.claude-…", "anthropic.claude-…".
  const dotted = n.match(/^(?:[a-z]{2}\.)?(anthropic|meta|mistral|cohere|amazon|deepseek|qwen)\.(.+)$/);
  if (dotted) return PREFIXES[dotted[1]!] ?? null;
  const slash = n.lastIndexOf("/");
  if (slash >= 0) {
    const prefix = n.slice(0, slash).split("/").pop()!;
    if (PREFIXES[prefix]) return PREFIXES[prefix];
    n = n.slice(slash + 1);
  }
  for (const [re, vendor] of NAMES) if (re.test(n)) return vendor;
  return null;
}

/** The model's maker: the admin's (also an explicit "unknown"), else the guess. */
export function vendorOf(m: { name: string; vendor: string | null; vendorSet: boolean }): string | null {
  return m.vendorSet ? m.vendor : guessVendor(m.name);
}

/** Same maker, compared without case. */
export function sameVendor(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
