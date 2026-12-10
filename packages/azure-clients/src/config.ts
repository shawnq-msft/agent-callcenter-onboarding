import { DefaultAzureCredential, type TokenCredential } from "@azure/identity";
import { DEFAULTS } from "@cc-onboarding/shared";

export type ProviderMode = "auto" | "azure" | "offline";

export interface AzureClientsConfig {
  providerMode: ProviderMode;
  voiceliveEndpoint?: string;
  voiceliveApiKey?: string;
  voiceliveApiVersion: string;
  voiceliveModel: string;
  ttsVoice: string;
  decisionEndpoint?: string;
  decisionDeployment: string;
  decisionApiKey?: string;
  llmEndpoint?: string;
  llmDeployment: string;
  llmApiKey?: string;
  speechEndpoint?: string;
  speechRegion?: string;
  speechApiKey?: string;
}

export function loadAzureClientsConfig(
  env: Record<string, string | undefined> = process.env
): AzureClientsConfig {
  const rawMode = (env.RUNTIME_PROVIDER_MODE ?? "auto").toLowerCase();
  const providerMode: ProviderMode =
    rawMode === "azure" || rawMode === "offline" ? rawMode : "auto";

  return {
    providerMode,
    voiceliveEndpoint: env.AZURE_VOICELIVE_ENDPOINT?.trim() || undefined,
    voiceliveApiKey: env.AZURE_VOICELIVE_API_KEY?.trim() || undefined,
    voiceliveApiVersion: env.AZURE_VOICELIVE_API_VERSION?.trim() || DEFAULTS.VOICELIVE_API_VERSION,
    voiceliveModel: env.AZURE_VOICELIVE_MODEL?.trim() || DEFAULTS.VOICELIVE_MODEL,
    ttsVoice: env.AZURE_VOICELIVE_TTS_VOICE?.trim() || DEFAULTS.VOICELIVE_VOICE_NAME,
    decisionEndpoint: env.AZURE_DECISION_ENDPOINT?.trim() || undefined,
    decisionDeployment: env.AZURE_DECISION_DEPLOYMENT?.trim() || DEFAULTS.DECISION_DEPLOYMENT,
    decisionApiKey: env.AZURE_DECISION_API_KEY?.trim() || undefined,
    llmEndpoint: env.AZURE_FOUNDRY_LLM_ENDPOINT?.trim() || undefined,
    llmDeployment: env.AZURE_FOUNDRY_LLM_DEPLOYMENT?.trim() || DEFAULTS.FOUNDRY_LLM_DEPLOYMENT,
    llmApiKey: env.AZURE_FOUNDRY_LLM_API_KEY?.trim() || undefined,
    speechEndpoint: env.AZURE_SPEECH_ENDPOINT?.trim() || undefined,
    speechRegion: env.AZURE_SPEECH_REGION?.trim() || undefined,
    speechApiKey: env.AZURE_SPEECH_API_KEY?.trim() || undefined
  };
}

let cachedCredential: TokenCredential | null = null;

export function getEntraCredential(): TokenCredential {
  if (!cachedCredential) {
    cachedCredential = new DefaultAzureCredential();
  }
  return cachedCredential;
}

export async function buildAzureAuthHeaders(options: {
  apiKey?: string;
  apiKeyHeader?: "api-key" | "Ocp-Apim-Subscription-Key";
  scope?: string;
  credential?: TokenCredential;
}): Promise<Record<string, string>> {
  if (options.apiKey) {
    return {
      [options.apiKeyHeader ?? "api-key"]: options.apiKey
    };
  }
  const cred = options.credential ?? getEntraCredential();
  const token = await cred.getToken(options.scope ?? "https://cognitiveservices.azure.com/.default");
  if (!token?.token) {
    throw new Error("Failed to acquire Entra ID access token for Azure Cognitive Services.");
  }
  return {
    Authorization: `Bearer ${token.token}`
  };
}

export function shouldUseLiveAzure(
  mode: ProviderMode,
  endpoint: string | undefined
): boolean {
  if (mode === "offline") return false;
  if (mode === "azure") {
    if (!endpoint) {
      throw new Error("RUNTIME_PROVIDER_MODE=azure requires the target Azure endpoint to be configured.");
    }
    return true;
  }
  return Boolean(endpoint && endpoint.length > 0);
}
