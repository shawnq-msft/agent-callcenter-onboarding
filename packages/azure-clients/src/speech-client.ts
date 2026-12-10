import { readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULTS } from "@cc-onboarding/shared";
import {
  buildAzureAuthHeaders,
  loadAzureClientsConfig,
  shouldUseLiveAzure,
  type AzureClientsConfig
} from "./config.js";

export interface TranscribedPhrase {
  speaker: "customer" | "agent" | "unknown";
  channel?: number;
  startMs: number;
  endMs: number;
  text: string;
  words?: Array<{ text: string; startMs: number; endMs: number }>;
}

export interface FastTranscriptionResult {
  provider: "azure-speech-fast-transcription" | "offline-transcript";
  locale: string;
  phrases: TranscribedPhrase[];
}

export class SpeechFastTranscriptionClient {
  private readonly config: AzureClientsConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config?: Partial<AzureClientsConfig>, fetchFn: typeof fetch = fetch) {
    this.config = { ...loadAzureClientsConfig(), ...config };
    this.fetchFn = fetchFn;
  }

  get isLiveConfigured(): boolean {
    const endpoint =
      this.config.speechEndpoint ??
      (this.config.speechRegion
        ? `https://${this.config.speechRegion}.api.cognitive.microsoft.com`
        : undefined);
    return shouldUseLiveAzure(this.config.providerMode, endpoint);
  }

  async transcribeFile(options: {
    filePath: string;
    locales?: string[];
    trueStereo?: boolean;
    maxSpeakers?: number;
  }): Promise<FastTranscriptionResult> {
    const locales = options.locales ?? ["zh-CN"];

    if (!this.isLiveConfigured) {
      return this.transcribeOffline(options.filePath, locales[0] ?? "zh-CN");
    }

    const base = (
      this.config.speechEndpoint ??
      `https://${this.config.speechRegion}.api.cognitive.microsoft.com`
    ).replace(/\/+$/, "");

    const url = `${base}/speechtotext/transcriptions:transcribe?api-version=${DEFAULTS.SPEECH_API_VERSION}`;
    const headers = await buildAzureAuthHeaders({
      apiKey: this.config.speechApiKey,
      apiKeyHeader: "Ocp-Apim-Subscription-Key"
    });

    const audioBytes = await readFile(options.filePath);
    const definition: Record<string, unknown> = {
      locales,
      profanityFilterMode: "None"
    };
    if (options.trueStereo) {
      definition.channels = [0, 1];
    } else {
      definition.diarization = {
        enabled: true,
        maxSpeakers: options.maxSpeakers ?? 4
      };
    }

    const form = new FormData();
    form.append("audio", new Blob([audioBytes]), path.basename(options.filePath));
    form.append("definition", JSON.stringify(definition));

    const res = await this.fetchFn(url, {
      method: "POST",
      headers,
      body: form
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Azure Speech Fast Transcription HTTP ${res.status}: ${errText.slice(0, 400)}`);
    }

    const data = (await res.json()) as {
      phrases?: Array<{
        channel?: number;
        speaker?: number;
        offsetMilliseconds?: number;
        durationMilliseconds?: number;
        text?: string;
        words?: Array<{ text: string; offsetMilliseconds: number; durationMilliseconds: number }>;
      }>;
    };

    const phrases: TranscribedPhrase[] = (data.phrases ?? []).map((p) => {
      const startMs = p.offsetMilliseconds ?? 0;
      const endMs = startMs + (p.durationMilliseconds ?? 0);
      const speakerIndex = options.trueStereo ? p.channel ?? 0 : p.speaker ?? 0;
      const speaker: TranscribedPhrase["speaker"] = speakerIndex === 0 ? "agent" : "customer";
      return {
        speaker,
        channel: p.channel,
        startMs,
        endMs,
        text: p.text ?? "",
        words: p.words?.map((w) => ({
          text: w.text,
          startMs: w.offsetMilliseconds,
          endMs: w.offsetMilliseconds + w.durationMilliseconds
        }))
      };
    });

    return {
      provider: "azure-speech-fast-transcription",
      locale: locales[0] ?? "zh-CN",
      phrases
    };
  }

  private async transcribeOffline(
    filePath: string,
    locale: string
  ): Promise<FastTranscriptionResult> {
    // Prefer companion .transcript.json if present next to the audio file
    const companionPath = filePath.replace(/\.[^.]+$/, ".transcript.json");
    try {
      const raw = await readFile(companionPath, "utf8");
      const parsed = JSON.parse(raw) as {
        locale?: string;
        phrases?: TranscribedPhrase[];
      };
      if (Array.isArray(parsed.phrases)) {
        return {
          provider: "offline-transcript",
          locale: parsed.locale ?? locale,
          phrases: parsed.phrases
        };
      }
    } catch {
      // Fallback: synthesize a placeholder phrase from audio file presence
    }

    return {
      provider: "offline-transcript",
      locale,
      phrases: [
        {
          speaker: "agent",
          channel: 0,
          startMs: 300,
          endMs: 2000,
          text: "您好，欢迎致电客服中心，请问有什么可以帮您？"
        },
        {
          speaker: "customer",
          channel: 1,
          startMs: 2200,
          endMs: 4200,
          text: "你好，我想咨询一下订单与售后质保政策。"
        }
      ]
    };
  }
}
