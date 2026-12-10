import type { TokenUsageBreakdown } from "./schemas.js";

/**
 * Public list rates (USD per 1M tokens) for Azure Voice Live / Realtime & Foundry models.
 * Audio & text input/output and cached inputs are strictly disjoint meters.
 */
export interface ModelRateCard {
  textInputPer1M: number;
  cachedTextInputPer1M: number;
  audioInputPer1M: number;
  cachedAudioInputPer1M: number;
  textOutputPer1M: number;
  audioOutputPer1M: number;
}

export const MODEL_RATE_CARDS: Record<string, ModelRateCard> = {
  "gpt-realtime-2.1": {
    textInputPer1M: 4.0,
    cachedTextInputPer1M: 0.4,
    audioInputPer1M: 32.0,
    cachedAudioInputPer1M: 0.4,
    textOutputPer1M: 16.0,
    audioOutputPer1M: 64.0
  },
  "gpt-realtime": {
    textInputPer1M: 4.0,
    cachedTextInputPer1M: 0.4,
    audioInputPer1M: 32.0,
    cachedAudioInputPer1M: 0.4,
    textOutputPer1M: 16.0,
    audioOutputPer1M: 64.0
  },
  "gpt-realtime-mini": {
    textInputPer1M: 0.6,
    cachedTextInputPer1M: 0.06,
    audioInputPer1M: 10.0,
    cachedAudioInputPer1M: 0.3,
    textOutputPer1M: 2.4,
    audioOutputPer1M: 20.0
  },
  "gpt-5.4": {
    textInputPer1M: 2.5,
    cachedTextInputPer1M: 0.25,
    audioInputPer1M: 0,
    cachedAudioInputPer1M: 0,
    textOutputPer1M: 10.0,
    audioOutputPer1M: 0
  },
  "Microsoft-Decision-1": {
    textInputPer1M: 0.15,
    cachedTextInputPer1M: 0.04,
    audioInputPer1M: 0,
    cachedAudioInputPer1M: 0,
    textOutputPer1M: 0,
    audioOutputPer1M: 0
  },
  "Microsoft-Decision-1.1": {
    textInputPer1M: 0.15,
    cachedTextInputPer1M: 0.04,
    audioInputPer1M: 0,
    cachedAudioInputPer1M: 0,
    textOutputPer1M: 0,
    audioOutputPer1M: 0
  }
};

export function getRateCard(model: string): ModelRateCard {
  if (MODEL_RATE_CARDS[model]) {
    return MODEL_RATE_CARDS[model];
  }
  const lower = model.toLowerCase();
  if (lower.includes("mini")) return MODEL_RATE_CARDS["gpt-realtime-mini"];
  if (lower.includes("decision")) return MODEL_RATE_CARDS["Microsoft-Decision-1"];
  if (lower.includes("gpt-5")) return MODEL_RATE_CARDS["gpt-5.4"];
  return MODEL_RATE_CARDS["gpt-realtime-2.1"];
}

export interface RawVoiceLiveUsage {
  inputTokenDetails?: {
    textTokens?: number;
    audioTokens?: number;
    cachedTokensDetails?: {
      textTokens?: number;
      audioTokens?: number;
    };
  };
  outputTokenDetails?: {
    textTokens?: number;
    audioTokens?: number;
  };
  // Snake-case fallback from raw REST / WebSocket payloads
  input_token_details?: {
    text_tokens?: number;
    audio_tokens?: number;
    cached_tokens_details?: {
      text_tokens?: number;
      audio_tokens?: number;
    };
  };
  output_token_details?: {
    text_tokens?: number;
    audio_tokens?: number;
  };
}

/**
 * Extracts exact 6 disjoint token meters from a Voice Live `response.done.response.usage` payload.
 */
export function extractDisjointUsage(raw?: RawVoiceLiveUsage | null): TokenUsageBreakdown {
  if (!raw) {
    return {
      textInput: 0,
      cachedTextInput: 0,
      audioInput: 0,
      cachedAudioInput: 0,
      textOutput: 0,
      audioOutput: 0
    };
  }
  const totalTextIn = raw.inputTokenDetails?.textTokens ?? raw.input_token_details?.text_tokens ?? 0;
  const cachedTextIn =
    raw.inputTokenDetails?.cachedTokensDetails?.textTokens ??
    raw.input_token_details?.cached_tokens_details?.text_tokens ??
    0;
  const totalAudioIn = raw.inputTokenDetails?.audioTokens ?? raw.input_token_details?.audio_tokens ?? 0;
  const cachedAudioIn =
    raw.inputTokenDetails?.cachedTokensDetails?.audioTokens ??
    raw.input_token_details?.cached_tokens_details?.audio_tokens ??
    0;
  const textOut = raw.outputTokenDetails?.textTokens ?? raw.output_token_details?.text_tokens ?? 0;
  const audioOut = raw.outputTokenDetails?.audioTokens ?? raw.output_token_details?.audio_tokens ?? 0;

  return {
    textInput: Math.max(0, totalTextIn - cachedTextIn),
    cachedTextInput: Math.max(0, cachedTextIn),
    audioInput: Math.max(0, totalAudioIn - cachedAudioIn),
    cachedAudioInput: Math.max(0, cachedAudioIn),
    textOutput: Math.max(0, textOut),
    audioOutput: Math.max(0, audioOut)
  };
}

export function addUsage(a: TokenUsageBreakdown, b: TokenUsageBreakdown): TokenUsageBreakdown {
  return {
    textInput: a.textInput + b.textInput,
    cachedTextInput: a.cachedTextInput + b.cachedTextInput,
    audioInput: a.audioInput + b.audioInput,
    cachedAudioInput: a.cachedAudioInput + b.cachedAudioInput,
    textOutput: a.textOutput + b.textOutput,
    audioOutput: a.audioOutput + b.audioOutput
  };
}

export function emptyUsage(): TokenUsageBreakdown {
  return {
    textInput: 0,
    cachedTextInput: 0,
    audioInput: 0,
    cachedAudioInput: 0,
    textOutput: 0,
    audioOutput: 0
  };
}

export interface CostBreakdownUsd {
  textInput: number;
  cachedTextInput: number;
  audioInput: number;
  cachedAudioInput: number;
  textOutput: number;
  audioOutput: number;
  totalUsd: number;
}

export function calculateCostUsd(usage: TokenUsageBreakdown, model: string): CostBreakdownUsd {
  const rate = getRateCard(model);
  const textInput = (usage.textInput / 1_000_000) * rate.textInputPer1M;
  const cachedTextInput = (usage.cachedTextInput / 1_000_000) * rate.cachedTextInputPer1M;
  const audioInput = (usage.audioInput / 1_000_000) * rate.audioInputPer1M;
  const cachedAudioInput = (usage.cachedAudioInput / 1_000_000) * rate.cachedAudioInputPer1M;
  const textOutput = (usage.textOutput / 1_000_000) * rate.textOutputPer1M;
  const audioOutput = (usage.audioOutput / 1_000_000) * rate.audioOutputPer1M;
  const totalUsd = textInput + cachedTextInput + audioInput + cachedAudioInput + textOutput + audioOutput;
  return {
    textInput,
    cachedTextInput,
    audioInput,
    cachedAudioInput,
    textOutput,
    audioOutput,
    totalUsd
  };
}

export function calculateUsdPerMin(totalUsd: number, conversationDurationMs: number): number {
  if (conversationDurationMs <= 0) return 0;
  return totalUsd / (conversationDurationMs / 60_000);
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export interface MatrixCostEstimate {
  mode: "routing-eval" | "dual-voicelive" | "human-recording";
  caseCount: number;
  repeats: number;
  totalCalls: number;
  estimatedAgentUsd: number;
  estimatedSimulatorUsd: number;
  estimatedDecisionUsd: number;
  estimatedTotalUsd: number;
  estimatedUsdPerMin: number;
  requiresSmokeGate: boolean;
}

export function estimateMatrixCostUsd(params: {
  mode: "routing-eval" | "dual-voicelive" | "human-recording";
  caseCount: number;
  repeats: number;
  avgTurnsPerCase?: number;
  avgCallMinutes?: number;
  model: string;
  simulatorModel?: string;
}): MatrixCostEstimate {
  const avgTurns = params.avgTurnsPerCase ?? 4;
  const avgMinutes = params.avgCallMinutes ?? 1.25;
  const totalCalls = params.caseCount * params.repeats;
  const decisionTokens = totalCalls * avgTurns * 900;
  const decisionCost = calculateCostUsd({ ...emptyUsage(), textInput: decisionTokens }, "Microsoft-Decision-1").totalUsd;

  if (params.mode === "routing-eval") {
    return {
      mode: params.mode,
      caseCount: params.caseCount,
      repeats: params.repeats,
      totalCalls,
      estimatedAgentUsd: decisionCost,
      estimatedSimulatorUsd: 0,
      estimatedDecisionUsd: decisionCost,
      estimatedTotalUsd: decisionCost,
      estimatedUsdPerMin: 0,
      requiresSmokeGate: false
    };
  }

  // Empirical Voice Live per-minute token profile for 24kHz zh-CN calls
  const perCallUsage: TokenUsageBreakdown = {
    textInput: Math.round(1400 * avgTurns),
    cachedTextInput: Math.round(900 * Math.max(0, avgTurns - 1)),
    audioInput: Math.round(1200 * avgMinutes),
    cachedAudioInput: Math.round(600 * avgMinutes),
    textOutput: Math.round(320 * avgTurns),
    audioOutput: Math.round(2100 * avgMinutes)
  };

  const singleAgentUsd = calculateCostUsd(perCallUsage, params.model).totalUsd;
  const estimatedAgentUsd = singleAgentUsd * totalCalls + decisionCost;
  const estimatedSimulatorUsd =
    params.mode === "dual-voicelive"
      ? calculateCostUsd(perCallUsage, params.simulatorModel ?? "gpt-realtime-mini").totalUsd * totalCalls
      : 0;
  const totalMinutes = Math.max(0.01, totalCalls * avgMinutes);

  return {
    mode: params.mode,
    caseCount: params.caseCount,
    repeats: params.repeats,
    totalCalls,
    estimatedAgentUsd,
    estimatedSimulatorUsd,
    estimatedDecisionUsd: decisionCost,
    estimatedTotalUsd: estimatedAgentUsd + estimatedSimulatorUsd,
    estimatedUsdPerMin: estimatedAgentUsd / totalMinutes,
    requiresSmokeGate: true
  };
}
