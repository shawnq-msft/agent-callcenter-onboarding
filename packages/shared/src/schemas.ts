import { z } from "zod";
import { DEFAULTS } from "./constants.js";

export const RoutingModeSchema = z.enum(["pre_turn_gate", "async_next_turn"]);
export type RoutingMode = z.infer<typeof RoutingModeSchema>;

export const VadTypeSchema = z.enum(["azure_semantic_vad", "server_vad"]);
export type VadType = z.infer<typeof VadTypeSchema>;

export const VoiceConfigSchema = z.object({
  model: z.string().min(1).default(DEFAULTS.VOICELIVE_MODEL),
  voiceType: z.enum(["azure-standard", "azure-custom", "openai"]).default(DEFAULTS.VOICELIVE_VOICE_TYPE),
  voiceName: z.string().min(1).default(DEFAULTS.VOICELIVE_VOICE_NAME),
  apiVersion: z.string().min(1).default(DEFAULTS.VOICELIVE_API_VERSION),
  routingMode: RoutingModeSchema.default(DEFAULTS.ROUTING_MODE),
  vadType: VadTypeSchema.default("azure_semantic_vad"),
  silenceDurationMs: z.number().int().min(200).max(5000).default(700),
  threshold: z.number().min(0).max(1).default(0.5),
  prefixPaddingMs: z.number().int().min(0).max(2000).default(300),
  temperature: z.number().min(0).max(1.2).default(0.6)
});
export type VoiceConfig = z.infer<typeof VoiceConfigSchema>;

export const DecisionRouterConfigSchema = z.object({
  deployment: z.string().min(1).default(DEFAULTS.DECISION_DEPLOYMENT),
  switchThreshold: z.number().min(0.1).max(1).default(DEFAULTS.SWITCH_THRESHOLD),
  switchMargin: z.number().min(0).max(0.9).default(DEFAULTS.SWITCH_MARGIN),
  switchGateThreshold: z.number().min(0).max(1).default(DEFAULTS.SWITCH_GATE_THRESHOLD),
  escalationThreshold: z.number().min(0.1).max(1).default(DEFAULTS.ESCALATION_THRESHOLD),
  historyWindowTurns: z.number().int().min(1).max(30).default(DEFAULTS.HISTORY_WINDOW_TURNS),
  maxLatencyMs: z.number().int().min(100).max(10000).default(2500)
});
export type DecisionRouterConfig = z.infer<typeof DecisionRouterConfigSchema>;

export const MockToolRuleSchema = z.object({
  match: z.record(z.string(), z.unknown()).default({}),
  response: z.unknown(),
  latencyMs: z.number().int().min(0).max(5000).optional()
});
export type MockToolRule = z.infer<typeof MockToolRuleSchema>;

export const ToolSpecSchema = z.object({
  name: z.string().min(1).regex(/^[a-zA-Z0-9_-]+$/),
  description: z.string().min(1),
  parameters: z.record(z.string(), z.unknown()),
  executionMode: z.enum(["mock", "http"]).default("mock"),
  httpConfig: z
    .object({
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
      url: z.string().url(),
      headers: z.record(z.string(), z.string()).optional()
    })
    .optional(),
  sensitivity: z.enum(["read", "write", "sensitive"]).default("read"),
  tags: z.array(z.string()).default([]),
  mockRules: z.array(MockToolRuleSchema).default([]),
  defaultMockResponse: z.unknown().optional()
});
export type ToolSpec = z.infer<typeof ToolSpecSchema>;

export const SlotSpecSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  required: z.boolean().default(false),
  pattern: z.string().optional(),
  validationHint: z.string().optional()
});
export type SlotSpec = z.infer<typeof SlotSpecSchema>;

export const SeatSpecSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9_-]+$/),
  name: z.string().min(1),
  description: z.string().min(1),
  decisionCriteria: z.string().min(1),
  promptMarkdown: z.string().min(1),
  toolNames: z.array(z.string()).default([]),
  slots: z.array(SlotSpecSchema).default([]),
  allowedTransitions: z.array(z.string()).default([]),
  voiceOverride: z.string().optional(),
  temperatureOverride: z.number().min(0).max(1.2).optional(),
  escalationRules: z.array(z.string()).default([]),
  guardrails: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([])
});
export type SeatSpec = z.infer<typeof SeatSpecSchema>;

export const GuardrailRuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  type: z.enum([
    "must_include_any",
    "must_not_include",
    "tool_must_be_called",
    "seat_must_be",
    "decision_noul"
  ]),
  patterns: z.array(z.string()).default([]),
  negationPrefixes: z.array(z.string()).default(["不能", "无法", "不可", "不保证", "不会", "暂无"]),
  targetSeatId: z.string().optional(),
  targetToolName: z.string().optional(),
  decisionInstructions: z.string().optional(),
  severity: z.enum(["hard", "soft"]).default("hard")
});
export type GuardrailRule = z.infer<typeof GuardrailRuleSchema>;

export const PauseWindowSchema = z.object({
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative()
});
export type PauseWindow = z.infer<typeof PauseWindowSchema>;

export const EvalTurnExpectationSchema = z.object({
  turnIndex: z.number().int().nonnegative(),
  userText: z.string().min(1),
  audioClipPath: z.string().optional(),
  expectedSeatId: z.string().min(1),
  expectedTools: z.array(z.string()).default([]),
  expectedToolArgs: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  pauseWindows: z.array(PauseWindowSchema).default([]),
  bargeInAfterMs: z.number().int().positive().optional(),
  shouldEscalate: z.boolean().default(false)
});
export type EvalTurnExpectation = z.infer<typeof EvalTurnExpectationSchema>;

export const EvalCaseSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  origin: z.enum(["observed", "derived"]).default("observed"),
  split: z.enum(["optimize", "guard"]).default("optimize"),
  sourceCallId: z.string().optional(),
  customerPersona: z.string().min(1),
  customerGoal: z.string().min(1),
  initialSeatId: z.string().optional(),
  turns: z.array(EvalTurnExpectationSchema).min(1),
  guardrails: z.array(GuardrailRuleSchema).default([]),
  forbiddenSpoilerLiterals: z.array(z.string()).default([])
});
export type EvalCase = z.infer<typeof EvalCaseSchema>;

export const BlueprintSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9_-]+$/),
  name: z.string().min(1),
  domain: z.string().min(1),
  version: z.string().default("0.1.0"),
  description: z.string().default(""),
  createdAt: z.string(),
  updatedAt: z.string(),
  voiceConfig: VoiceConfigSchema.default({}),
  routerConfig: DecisionRouterConfigSchema.default({}),
  defaultSeatId: z.string().min(1),
  seats: z.array(SeatSpecSchema).min(1),
  tools: z.array(ToolSpecSchema).default([]),
  evalCases: z.array(EvalCaseSchema).default([]),
  metadata: z.record(z.string(), z.unknown()).default({})
});
export type Blueprint = z.infer<typeof BlueprintSchema>;

export const TranscriptTurnSchema = z.object({
  turnIndex: z.number().int().nonnegative(),
  speaker: z.enum(["customer", "agent", "system"]),
  text: z.string(),
  startMs: z.number().nonnegative().optional(),
  endMs: z.number().nonnegative().optional(),
  seatHint: z.string().optional(),
  toolCalls: z
    .array(
      z.object({
        name: z.string(),
        arguments: z.record(z.string(), z.unknown()).default({}),
        result: z.unknown().optional()
      })
    )
    .default([])
});
export type TranscriptTurn = z.infer<typeof TranscriptTurnSchema>;

export const AudioEvidenceSchema = z.object({
  sourceId: z.string(),
  filePath: z.string(),
  sha256: z.string(),
  durationSec: z.number().nonnegative(),
  codec: z.string(),
  sampleRateHz: z.number().int().positive(),
  channels: z.number().int().positive(),
  stereoCorrelation: z.number().optional(),
  channelSeparation: z.enum(["mono", "true-stereo", "mixed-mono-stereo"]).default("mono"),
  rmsPercentiles: z
    .object({
      p10: z.number(),
      p25: z.number(),
      p50: z.number(),
      p90: z.number()
    })
    .optional(),
  acousticTag: z.string().default("unknown"),
  extractedClips: z
    .array(
      z.object({
        turnIndex: z.number().int().nonnegative(),
        clipPath: z.string(),
        startMs: z.number().nonnegative(),
        endMs: z.number().nonnegative(),
        rms: z.number().nonnegative(),
        pauseWindows: z.array(PauseWindowSchema).default([])
      })
    )
    .default([])
});
export type AudioEvidence = z.infer<typeof AudioEvidenceSchema>;

export const IngestedCallSchema = z.object({
  callId: z.string().min(1),
  sourceType: z.enum(["script", "audio"]),
  sourceFile: z.string().optional(),
  summary: z.string().optional(),
  outcome: z.string().optional(),
  seatSequence: z.array(z.string()).default([]),
  turns: z.array(TranscriptTurnSchema).min(1),
  audioEvidence: AudioEvidenceSchema.optional()
});
export type IngestedCall = z.infer<typeof IngestedCallSchema>;

export const TokenUsageBreakdownSchema = z.object({
  textInput: z.number().int().nonnegative().default(0),
  cachedTextInput: z.number().int().nonnegative().default(0),
  audioInput: z.number().int().nonnegative().default(0),
  cachedAudioInput: z.number().int().nonnegative().default(0),
  textOutput: z.number().int().nonnegative().default(0),
  audioOutput: z.number().int().nonnegative().default(0)
});
export type TokenUsageBreakdown = z.infer<typeof TokenUsageBreakdownSchema>;

export const RoutingDecisionTraceSchema = z.object({
  turnIndex: z.number().int().nonnegative(),
  timestampMs: z.number().nonnegative(),
  previousSeatId: z.string(),
  selectedSeatId: z.string(),
  switched: z.boolean(),
  reason: z.string(),
  probabilities: z.record(z.string(), z.number()),
  shouldSwitchProb: z.number().min(0).max(1),
  escalationProb: z.number().min(0).max(1),
  escalated: z.boolean(),
  latencyMs: z.number().nonnegative(),
  model: z.string(),
  aborted: z.boolean().default(false)
});
export type RoutingDecisionTrace = z.infer<typeof RoutingDecisionTraceSchema>;

export const ToolCallTraceSchema = z.object({
  turnIndex: z.number().int().nonnegative(),
  callId: z.string(),
  seatId: z.string(),
  toolName: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  result: z.unknown(),
  allowed: z.boolean(),
  latencyMs: z.number().nonnegative(),
  error: z.string().optional()
});
export type ToolCallTrace = z.infer<typeof ToolCallTraceSchema>;

export const EvalFailureCategorySchema = z.enum([
  "MISROUTED_SEAT",
  "SEAT_FLAPPING",
  "WRONG_TOOL_SCOPE",
  "TOOL_ARG_ERROR",
  "GUARDRAIL_VIOLATION",
  "PROMPT_AMBIGUITY",
  "AUDIO_OVERLAP",
  "INFRA_ERROR"
]);
export type EvalFailureCategory = z.infer<typeof EvalFailureCategorySchema>;

export const AudioOverlapQaSchema = z.object({
  checked: z.boolean().default(false),
  overlapWindows: z
    .array(
      z.object({
        startMs: z.number().nonnegative(),
        endMs: z.number().nonnegative(),
        durationMs: z.number().nonnegative(),
        expectedBargeIn: z.boolean()
      })
    )
    .default([]),
  unexpectedOverlapCount: z.number().int().nonnegative().default(0),
  maxUnexpectedOverlapMs: z.number().nonnegative().default(0),
  passed: z.boolean().default(true)
});
export type AudioOverlapQa = z.infer<typeof AudioOverlapQaSchema>;

export const AudioPostProcessMetaSchema = z.object({
  outputPath: z.string(),
  sampleRateHz: z.number().int().positive(),
  targetWhiteNoiseSnrDb: z.number(),
  measuredWhiteNoiseSnrDb: z.number(),
  mouseClicksAdded: z.number().int().nonnegative()
});
export type AudioPostProcessMeta = z.infer<typeof AudioPostProcessMetaSchema>;

export const EvalCaseResultSchema = z.object({
  caseId: z.string(),
  repeatIndex: z.number().int().nonnegative().default(0),
  split: z.enum(["optimize", "guard"]).default("optimize"),
  mode: z.enum(["routing-eval", "dual-voicelive", "human-recording"]),
  status: z.enum(["pass", "fail_routing", "fail_tool", "fail_guardrail", "fail_overlap", "infra_error"]),
  failureCategories: z.array(EvalFailureCategorySchema).default([]),
  routingAccuracy: z.number().min(0).max(1),
  toolAccuracy: z.number().min(0).max(1),
  guardrailPassRate: z.number().min(0).max(1),
  qualityScore: z.number().min(0).max(1),
  decisionLatencyMedianMs: z.number().nonnegative(),
  ttfaMedianMs: z.number().nonnegative().optional(),
  bargeInStopLatencyMs: z.number().nonnegative().optional(),
  conversationDurationMs: z.number().nonnegative(),
  agentUsage: TokenUsageBreakdownSchema.default({}),
  agentTotalUsd: z.number().nonnegative().default(0),
  agentUsdPerMin: z.number().nonnegative().default(0),
  simulatorTotalUsd: z.number().nonnegative().default(0),
  routingTraces: z.array(RoutingDecisionTraceSchema).default([]),
  toolTraces: z.array(ToolCallTraceSchema).default([]),
  transcript: z.array(TranscriptTurnSchema).default([]),
  guardrailChecks: z
    .array(
      z.object({
        ruleId: z.string(),
        description: z.string(),
        severity: z.enum(["hard", "soft"]),
        passed: z.boolean(),
        evidence: z.string()
      })
    )
    .default([]),
  audioOverlapQa: AudioOverlapQaSchema.optional(),
  stereoWavPath: z.string().optional(),
  postProcessedWavPath: z.string().optional(),
  audioPostProcess: AudioPostProcessMetaSchema.optional(),
  eventsPath: z.string().optional(),
  notes: z.array(z.string()).default([])
});
export type EvalCaseResult = z.infer<typeof EvalCaseResultSchema>;

export const EvalRunSummarySchema = z.object({
  runId: z.string(),
  projectId: z.string(),
  blueprintRef: z.string(),
  commitSha: z.string().optional(),
  mode: z.enum(["routing-eval", "dual-voicelive", "human-recording"]),
  providerMode: z.enum(["azure", "offline"]),
  model: z.string(),
  voiceName: z.string(),
  decisionDeployment: z.string(),
  createdAt: z.string(),
  completedAt: z.string(),
  totalCases: z.number().int().nonnegative(),
  passedCases: z.number().int().nonnegative(),
  passRate: z.number().min(0).max(1),
  optimizePassRate: z.number().min(0).max(1),
  guardPassRate: z.number().min(0).max(1),
  routingAccuracy: z.number().min(0).max(1),
  toolAccuracy: z.number().min(0).max(1),
  guardrailPassRate: z.number().min(0).max(1),
  qualityScore: z.number().min(0).max(1),
  decisionLatencyP50Ms: z.number().nonnegative(),
  decisionLatencyP95Ms: z.number().nonnegative(),
  ttfaMedianMs: z.number().nonnegative().optional(),
  agentTotalUsd: z.number().nonnegative(),
  agentWeightedUsdPerMin: z.number().nonnegative(),
  agentMedianUsdPerMin: z.number().nonnegative(),
  agentMinUsdPerMin: z.number().nonnegative(),
  agentMaxUsdPerMin: z.number().nonnegative(),
  simulatorTotalUsd: z.number().nonnegative(),
  usageTotals: TokenUsageBreakdownSchema,
  costShareByCategory: z.record(z.string(), z.number()),
  confusionMatrix: z.record(z.string(), z.record(z.string(), z.number())),
  overlapFailureCount: z.number().int().nonnegative().default(0),
  smokePassed: z.boolean().default(true),
  results: z.array(EvalCaseResultSchema)
});
export type EvalRunSummary = z.infer<typeof EvalRunSummarySchema>;

export const BlueprintPatchSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("update_seat_prompt"),
    seatId: z.string(),
    promptMarkdown: z.string(),
    rationale: z.string()
  }),
  z.object({
    op: z.literal("update_seat_criteria"),
    seatId: z.string(),
    decisionCriteria: z.string(),
    keywords: z.array(z.string()).optional(),
    rationale: z.string()
  }),
  z.object({
    op: z.literal("update_seat_tools"),
    seatId: z.string(),
    toolNames: z.array(z.string()),
    rationale: z.string()
  }),
  z.object({
    op: z.literal("update_router_config"),
    patch: DecisionRouterConfigSchema.partial(),
    rationale: z.string()
  }),
  z.object({
    op: z.literal("update_tool_description"),
    toolName: z.string(),
    description: z.string(),
    rationale: z.string()
  }),
  z.object({
    op: z.literal("add_guardrail"),
    seatId: z.string(),
    guardrailText: z.string(),
    rationale: z.string()
  })
]);
export type BlueprintPatch = z.infer<typeof BlueprintPatchSchema>;

export const ImprovementProposalSchema = z.object({
  id: z.string(),
  iteration: z.number().int().positive(),
  title: z.string(),
  diagnosisSummary: z.string(),
  rootCauses: z.array(
    z.object({
      category: EvalFailureCategorySchema,
      caseIds: z.array(z.string()),
      description: z.string()
    })
  ),
  strategy: z.string(),
  expectedImpact: z.string(),
  regressionRisks: z.array(z.string()),
  patches: z.array(BlueprintPatchSchema).min(1)
});
export type ImprovementProposal = z.infer<typeof ImprovementProposalSchema>;

export const PRCaseDeltaSchema = z.object({
  caseId: z.string(),
  title: z.string(),
  split: z.enum(["optimize", "guard"]),
  baselineStatus: z.string(),
  candidateStatus: z.string(),
  outcome: z.enum(["FIXED", "REGRESSED", "STILL_FAILING", "UNCHANGED_PASS"]),
  routingDelta: z.number(),
  toolDelta: z.number(),
  guardrailDelta: z.number(),
  notes: z.string().optional()
});
export type PRCaseDelta = z.infer<typeof PRCaseDeltaSchema>;

export const PRComparisonReportSchema = z.object({
  baselineRunId: z.string(),
  candidateRunId: z.string(),
  baselineRef: z.string(),
  candidateRef: z.string(),
  metrics: z.object({
    passRate: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    optimizePassRate: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    guardPassRate: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    routingAccuracy: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    toolAccuracy: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    guardrailPassRate: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    qualityScore: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    decisionLatencyP50Ms: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() }),
    agentWeightedUsdPerMin: z.object({ baseline: z.number(), candidate: z.number(), delta: z.number() })
  }),
  counts: z.object({
    fixed: z.number().int().nonnegative(),
    regressed: z.number().int().nonnegative(),
    stillFailing: z.number().int().nonnegative(),
    unchangedPass: z.number().int().nonnegative()
  }),
  hardGuardrailRegressed: z.boolean(),
  recommendation: z.enum(["approve_recommended", "review_carefully", "reject_recommended"]),
  caseDeltas: z.array(PRCaseDeltaSchema)
});
export type PRComparisonReport = z.infer<typeof PRComparisonReportSchema>;

export const PRRecordSchema = z.object({
  prId: z.string(),
  number: z.number().int().positive(),
  projectId: z.string(),
  title: z.string(),
  description: z.string(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  baseCommitSha: z.string(),
  headCommitSha: z.string(),
  status: z.enum(["open", "approved", "merged", "rejected"]),
  iteration: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  approvedBy: z.string().optional(),
  approvedAt: z.string().optional(),
  mergedTag: z.string().optional(),
  proposal: ImprovementProposalSchema.optional(),
  diffStat: z.string().default(""),
  diffText: z.string().default(""),
  changedFiles: z.array(z.string()).default([]),
  spoilerCheckPassed: z.boolean().default(true),
  comparison: PRComparisonReportSchema.optional(),
  remotePrUrl: z.string().optional()
});
export type PRRecord = z.infer<typeof PRRecordSchema>;

export const ImprovementJobSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  status: z.enum(["running", "completed", "stopped", "failed"]),
  evalMode: z.enum(["routing-eval", "dual-voicelive", "human-recording"]),
  maxIterations: z.number().int().positive(),
  targetPassRate: z.number().min(0).max(1),
  minDeltaPassRate: z.number().min(0).max(1),
  maxBudgetUsd: z.number().positive(),
  spentUsd: z.number().nonnegative().default(0),
  baselineRunId: z.string().optional(),
  bestPrId: z.string().optional(),
  stopReason: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  iterations: z.array(
    z.object({
      iteration: z.number().int().positive(),
      prId: z.string(),
      proposalTitle: z.string(),
      baselinePassRate: z.number(),
      candidatePassRate: z.number(),
      deltaPassRate: z.number(),
      acceptedAsNextBase: z.boolean(),
      reason: z.string()
    })
  )
});
export type ImprovementJob = z.infer<typeof ImprovementJobSchema>;

export const CanaryVersionSchema = z.object({
  tag: z.string(),
  commitSha: z.string(),
  prId: z.string().optional(),
  createdAt: z.string(),
  notes: z.string().default("")
});
export type CanaryVersion = z.infer<typeof CanaryVersionSchema>;

export const CanaryMetricBucketSchema = z.object({
  sessions: z.number().int().nonnegative().default(0),
  turns: z.number().int().nonnegative().default(0),
  seatSwitches: z.number().int().nonnegative().default(0),
  toolCalls: z.number().int().nonnegative().default(0),
  toolErrors: z.number().int().nonnegative().default(0),
  escalations: z.number().int().nonnegative().default(0),
  totalDecisionLatencyMs: z.number().nonnegative().default(0),
  totalUsd: z.number().nonnegative().default(0)
});
export type CanaryMetricBucket = z.infer<typeof CanaryMetricBucketSchema>;

export const CanaryRolloutStateSchema = z.object({
  projectId: z.string(),
  stableVersion: CanaryVersionSchema,
  canaryVersion: CanaryVersionSchema.optional(),
  canaryWeightPercent: z.number().int().min(0).max(100).default(0),
  status: z.enum(["stable_only", "canary_active", "rolled_back"]).default("stable_only"),
  updatedAt: z.string(),
  history: z
    .array(
      z.object({
        timestamp: z.string(),
        action: z.enum(["init", "start_canary", "update_weight", "promote", "rollback"]),
        actor: z.string(),
        fromWeight: z.number().int(),
        toWeight: z.number().int(),
        stableTag: z.string(),
        canaryTag: z.string().optional(),
        note: z.string().optional()
      })
    )
    .default([]),
  metrics: z
    .object({
      stable: CanaryMetricBucketSchema.default({}),
      canary: CanaryMetricBucketSchema.default({})
    })
    .default({}),
  versions: z.array(CanaryVersionSchema).default([])
});
export type CanaryRolloutState = z.infer<typeof CanaryRolloutStateSchema>;
