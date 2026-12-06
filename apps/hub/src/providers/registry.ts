import { decryptSecret } from "../lib/crypto.js";
import type { ModelRow, ProviderRow } from "../services/serialize.js";
import { DemoProvider } from "./demo.js";
import { isOpenRouter, OpenAICompatibleProvider } from "./openai-compatible.js";
import { type ModelProvider, ProviderError } from "./types.js";

/** Lets tests substitute a provider for a given model (e.g. the scripted test model). */
export type ProviderOverride = (target: { provider: ProviderRow; model: ModelRow }) => ModelProvider | undefined;

export class ProviderRegistry {
  private readonly demo = new DemoProvider();

  constructor(
    private readonly secretsKey: Buffer,
    private readonly override?: ProviderOverride,
  ) {}

  resolve(provider: ProviderRow, model: ModelRow): ModelProvider {
    const overridden = this.override?.({ provider, model });
    if (overridden) return overridden;
    if (provider.kind === "mock") return this.demo;
    return this.openAICompatible(provider);
  }

  openAICompatible(provider: ProviderRow): OpenAICompatibleProvider {
    if (!provider.baseUrl) {
      throw new ProviderError("bad_response", `Leverantören "${provider.name}" saknar adress (base URL).`);
    }
    let apiKey: string | null = null;
    if (provider.apiKeyEncrypted) {
      try {
        apiKey = decryptSecret(provider.apiKeyEncrypted, this.secretsKey);
      } catch {
        throw new ProviderError(
          "auth",
          `API-nyckeln för "${provider.name}" kunde inte dekrypteras. Har SECRETS_KEY ändrats? Ange nyckeln på nytt.`,
        );
      }
    }
    return new OpenAICompatibleProvider({ baseUrl: provider.baseUrl, apiKey, openRouter: isOpenRouter(provider.baseUrl) });
  }
}
