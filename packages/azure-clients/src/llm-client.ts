import {
  buildAzureAuthHeaders,
  loadAzureClientsConfig,
  shouldUseLiveAzure,
  type AzureClientsConfig
} from "./config.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface FoundryLlmClientOptions {
  config?: Partial<AzureClientsConfig>;
  fetchFn?: typeof fetch;
}

export class FoundryLlmClient {
  private readonly config: AzureClientsConfig;
  private readonly fetchFn: typeof fetch;

  constructor(options?: FoundryLlmClientOptions) {
    this.config = { ...loadAzureClientsConfig(), ...options?.config };
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  get isLiveConfigured(): boolean {
    return shouldUseLiveAzure(this.config.providerMode, this.config.llmEndpoint);
  }

  async completeJson<T>(options: {
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
  }): Promise<T> {
    if (!this.isLiveConfigured) {
      throw new Error("FoundryLlmClient is in offline mode; use deterministic fallback generator.");
    }

    const endpoint = this.config.llmEndpoint!.replace(/\/+$/, "");
    const deployment = this.config.llmDeployment;
    const url = endpoint.includes("/chat/completions")
      ? endpoint
      : `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=2025-01-01-preview`;

    const headers = {
      "Content-Type": "application/json",
      ...(await buildAzureAuthHeaders({ apiKey: this.config.llmApiKey }))
    };

    const res = await this.fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: deployment,
        messages: options.messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 4096,
        response_format: { type: "json_object" }
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Foundry LLM HTTP ${res.status}: ${errText.slice(0, 400)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("Foundry LLM returned empty completion content.");
    }
    return JSON.parse(content) as T;
  }
}
