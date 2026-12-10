import type { FoundryLlmClient } from "@cc-onboarding/azure-clients";
import {
  BlueprintSchema,
  DEFAULTS,
  runBlueprintSpoilerCheck,
  type Blueprint,
  type IngestedCall,
  type SpoilerCheckReport,
  type ToolSpec
} from "@cc-onboarding/shared";
import { buildStratifiedEvalCases } from "./eval-case-builder.js";
import { mineCallCenterInsights, type MinedCallCenterInsights } from "./intent-miner.js";
import {
  generateSeatsFromInsights,
  type BaselineProfileMode
} from "./seat-partitioner.js";

export * from "./intent-miner.js";
export * from "./seat-partitioner.js";
export * from "./eval-case-builder.js";

export interface GenerateBlueprintOptions {
  projectId: string;
  projectName?: string;
  calls: IngestedCall[];
  tools: ToolSpec[];
  profileMode?: BaselineProfileMode;
  llmClient?: FoundryLlmClient;
}

export interface GeneratedBlueprintBundle {
  blueprint: Blueprint;
  insights: MinedCallCenterInsights;
  spoilerCheck: SpoilerCheckReport;
}

export async function generateCallCenterBlueprint(
  options: GenerateBlueprintOptions
): Promise<GeneratedBlueprintBundle> {
  const profileMode = options.profileMode ?? "realistic_v0";
  const insights = mineCallCenterInsights(options.calls, options.tools);

  const seats = await generateSeatsFromInsights({
    insights,
    tools: options.tools,
    profileMode,
    llmClient: options.llmClient
  });

  const evalCases = buildStratifiedEvalCases(options.calls, seats);
  const now = new Date().toISOString();
  const defaultSeatId = seats.some((s) => s.id === "welcome_triage")
    ? "welcome_triage"
    : seats[0]!.id;

  const blueprint = BlueprintSchema.parse({
    id: options.projectId,
    name: options.projectName ?? insights.brandName,
    domain: insights.domain,
    version: "0.1.0",
    description: `从 ${options.calls.length} 通通话记录与 ${options.tools.length} 个客户工具反向生成的坐席蓝图（${seats.length} 个坐席，${evalCases.length} 个集内测试用例）。`,
    createdAt: now,
    updatedAt: now,
    voiceConfig: {
      model: DEFAULTS.VOICELIVE_MODEL,
      voiceType: DEFAULTS.VOICELIVE_VOICE_TYPE,
      voiceName: DEFAULTS.VOICELIVE_VOICE_NAME,
      apiVersion: DEFAULTS.VOICELIVE_API_VERSION,
      routingMode: DEFAULTS.ROUTING_MODE,
      vadType: "azure_semantic_vad",
      silenceDurationMs: 700,
      threshold: 0.5,
      prefixPaddingMs: 300,
      temperature: 0.6
    },
    routerConfig: {
      deployment: DEFAULTS.DECISION_DEPLOYMENT,
      switchThreshold: DEFAULTS.SWITCH_THRESHOLD,
      switchMargin: DEFAULTS.SWITCH_MARGIN,
      switchGateThreshold: DEFAULTS.SWITCH_GATE_THRESHOLD,
      escalationThreshold: DEFAULTS.ESCALATION_THRESHOLD,
      historyWindowTurns: DEFAULTS.HISTORY_WINDOW_TURNS,
      maxLatencyMs: 2500
    },
    defaultSeatId,
    seats,
    tools: options.tools,
    evalCases,
    metadata: {
      profileMode,
      ingestedCallCount: options.calls.length,
      audioCallCount: options.calls.filter((c) => c.sourceType === "audio").length,
      globalGuardrailHints: insights.globalGuardrailHints
    }
  });

  const spoilerCheck = runBlueprintSpoilerCheck(blueprint);
  if (!spoilerCheck.passed) {
    throw new Error(
      `Generated blueprint failed unscripted spoiler check: ${spoilerCheck.violations
        .map((v) => `[${v.seatId}] ${v.detail}`)
        .join("; ")}`
    );
  }

  return { blueprint, insights, spoilerCheck };
}
