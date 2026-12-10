export type EvalMode = "routing-eval" | "dual-voicelive" | "human-recording";
export type RoutingMode = "pre_turn_gate" | "async_next_turn";
export type ProfileMode = "realistic_v0" | "polished";

export interface HealthResponse {
  status: string;
  defaults: {
    voiceliveModel: string;
    ttsVoice: string;
    decisionDeployment: string;
    llmDeployment: string;
    routingMode: RoutingMode;
  };
  providers: {
    mode: string;
    voiceLiveLiveReady: boolean;
    decision1LiveReady: boolean;
    llmLiveReady: boolean;
    speechLiveReady: boolean;
  };
}

export interface ProjectMetadata {
  id: string;
  name: string;
  domain: string;
  description: string;
  profileMode: ProfileMode;
  createdAt: string;
  updatedAt: string;
  sourceSummary: {
    totalCalls: number;
    scriptCalls: number;
    audioCalls: number;
    toolCount: number;
    sourceKind: "demo" | "upload";
    warnings: string[];
  };
}

export interface MockToolRule {
  match: Record<string, unknown>;
  response: unknown;
  latencyMs?: number;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  executionMode: "mock" | "http";
  httpConfig?: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    url: string;
    headers?: Record<string, string>;
  };
  sensitivity: "read" | "write" | "sensitive";
  tags: string[];
  mockRules: MockToolRule[];
  defaultMockResponse?: unknown;
}

export interface SlotSpec {
  name: string;
  description: string;
  required: boolean;
  pattern?: string;
  validationHint?: string;
}

export interface SeatSpec {
  id: string;
  name: string;
  description: string;
  decisionCriteria: string;
  promptMarkdown: string;
  toolNames: string[];
  slots: SlotSpec[];
  allowedTransitions: string[];
  voiceOverride?: string;
  temperatureOverride?: number;
  escalationRules: string[];
  guardrails: string[];
  keywords: string[];
}

export interface DecisionRouterConfig {
  deployment: string;
  switchThreshold: number;
  switchMargin: number;
  switchGateThreshold: number;
  escalationThreshold: number;
  historyWindowTurns: number;
  maxLatencyMs: number;
}

export interface VoiceConfig {
  model: string;
  voiceType: "azure-standard" | "azure-custom" | "openai";
  voiceName: string;
  apiVersion: string;
  routingMode: RoutingMode;
  vadType: "azure_semantic_vad" | "server_vad";
  silenceDurationMs: number;
  threshold: number;
  prefixPaddingMs: number;
  temperature: number;
}

export interface GuardrailRule {
  id: string;
  description: string;
  type: "must_include_any" | "must_not_include" | "tool_must_be_called" | "seat_must_be" | "decision_noul";
  patterns: string[];
  negationPrefixes: string[];
  targetSeatId?: string;
  targetToolName?: string;
  decisionInstructions?: string;
  severity: "hard" | "soft";
}

export interface EvalTurnExpectation {
  turnIndex: number;
  userText: string;
  audioClipPath?: string;
  expectedSeatId: string;
  expectedTools: string[];
  expectedToolArgs?: Record<string, Record<string, unknown>>;
  pauseWindows: Array<{ startMs: number; endMs: number; durationMs: number }>;
  bargeInAfterMs?: number;
  shouldEscalate: boolean;
}

export interface EvalCase {
  id: string;
  title: string;
  origin: "observed" | "derived";
  split: "optimize" | "guard";
  sourceCallId?: string;
  customerPersona: string;
  customerGoal: string;
  initialSeatId?: string;
  turns: EvalTurnExpectation[];
  guardrails: GuardrailRule[];
  forbiddenSpoilerLiterals: string[];
}

export interface Blueprint {
  id: string;
  name: string;
  domain: string;
  version: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  voiceConfig: VoiceConfig;
  routerConfig: DecisionRouterConfig;
  defaultSeatId: string;
  seats: SeatSpec[];
  tools: ToolSpec[];
  evalCases: EvalCase[];
  metadata: Record<string, unknown>;
}

export interface SpoilerViolation {
  seatId: string;
  code:
    | "MISSING_SECTION"
    | "SCRIPTED_DIALOGUE"
    | "LEAKED_PHONE"
    | "LEAKED_ORDER_OR_ID"
    | "LEAKED_LITERAL";
  severity: "error" | "warning";
  detail: string;
  matchedText?: string;
}

export interface SpoilerCheckReport {
  passed: boolean;
  violations: SpoilerViolation[];
}

export interface TokenUsageBreakdown {
  textInput: number;
  cachedTextInput: number;
  audioInput: number;
  cachedAudioInput: number;
  textOutput: number;
  audioOutput: number;
}

export interface RoutingDecisionTrace {
  turnIndex: number;
  timestampMs: number;
  previousSeatId: string;
  selectedSeatId: string;
  switched: boolean;
  reason: string;
  probabilities: Record<string, number>;
  shouldSwitchProb: number;
  escalationProb: number;
  escalated: boolean;
  latencyMs: number;
  model: string;
  aborted: boolean;
}

export interface ToolCallTrace {
  turnIndex: number;
  callId: string;
  seatId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  result: unknown;
  allowed: boolean;
  latencyMs: number;
  error?: string;
}

export interface TranscriptTurn {
  turnIndex: number;
  speaker: "customer" | "agent" | "system";
  text: string;
  startMs?: number;
  endMs?: number;
  seatHint?: string;
  toolCalls: Array<{
    name: string;
    arguments: Record<string, unknown>;
    result?: unknown;
  }>;
}

export interface AudioOverlapQa {
  checked: boolean;
  overlapWindows: Array<{
    startMs: number;
    endMs: number;
    durationMs: number;
    expectedBargeIn: boolean;
  }>;
  unexpectedOverlapCount: number;
  maxUnexpectedOverlapMs: number;
  passed: boolean;
}

export interface AudioPostProcessMeta {
  outputPath: string;
  sampleRateHz: number;
  targetWhiteNoiseSnrDb: number;
  measuredWhiteNoiseSnrDb: number;
  mouseClicksAdded: number;
}

export interface EvalCaseResult {
  caseId: string;
  repeatIndex: number;
  split: "optimize" | "guard";
  mode: EvalMode;
  status: "pass" | "fail_routing" | "fail_tool" | "fail_guardrail" | "fail_overlap" | "infra_error";
  failureCategories: string[];
  routingAccuracy: number;
  toolAccuracy: number;
  guardrailPassRate: number;
  qualityScore: number;
  decisionLatencyMedianMs: number;
  ttfaMedianMs?: number;
  bargeInStopLatencyMs?: number;
  conversationDurationMs: number;
  agentUsage: TokenUsageBreakdown;
  agentTotalUsd: number;
  agentUsdPerMin: number;
  simulatorTotalUsd: number;
  routingTraces: RoutingDecisionTrace[];
  toolTraces: ToolCallTrace[];
  transcript: TranscriptTurn[];
  guardrailChecks: Array<{
    ruleId: string;
    description: string;
    severity: "hard" | "soft";
    passed: boolean;
    evidence: string;
  }>;
  audioOverlapQa?: AudioOverlapQa;
  stereoWavPath?: string;
  postProcessedWavPath?: string;
  audioPostProcess?: AudioPostProcessMeta;
  eventsPath?: string;
  notes: string[];
}

export interface EvalRunSummary {
  runId: string;
  projectId: string;
  blueprintRef: string;
  commitSha?: string;
  mode: EvalMode;
  providerMode: "azure" | "offline";
  model: string;
  voiceName: string;
  decisionDeployment: string;
  createdAt: string;
  completedAt: string;
  totalCases: number;
  passedCases: number;
  passRate: number;
  optimizePassRate: number;
  guardPassRate: number;
  routingAccuracy: number;
  toolAccuracy: number;
  guardrailPassRate: number;
  qualityScore: number;
  decisionLatencyP50Ms: number;
  decisionLatencyP95Ms: number;
  ttfaMedianMs?: number;
  agentTotalUsd: number;
  agentWeightedUsdPerMin: number;
  agentMedianUsdPerMin: number;
  agentMinUsdPerMin: number;
  agentMaxUsdPerMin: number;
  simulatorTotalUsd: number;
  usageTotals: TokenUsageBreakdown;
  costShareByCategory: Record<string, number>;
  confusionMatrix: Record<string, Record<string, number>>;
  overlapFailureCount: number;
  smokePassed: boolean;
  results: EvalCaseResult[];
}

export interface PreflightEstimate {
  mode: EvalMode;
  providerMode: "azure" | "offline";
  model: string;
  voiceName: string;
  decisionDeployment: string;
  caseCount: number;
  repeats: number;
  totalCalls: number;
  estimatedAgentUsd: number;
  estimatedSimulatorUsd: number;
  estimatedTotalUsd: number;
}

export interface MetricDelta {
  baseline: number;
  candidate: number;
  delta: number;
}

export interface PRCaseDelta {
  caseId: string;
  title: string;
  split: "optimize" | "guard";
  baselineStatus: string;
  candidateStatus: string;
  outcome: "FIXED" | "REGRESSED" | "STILL_FAILING" | "UNCHANGED_PASS";
  routingDelta: number;
  toolDelta: number;
  guardrailDelta: number;
  notes?: string;
}

export interface PRComparisonReport {
  baselineRunId: string;
  candidateRunId: string;
  baselineRef: string;
  candidateRef: string;
  metrics: {
    passRate: MetricDelta;
    optimizePassRate: MetricDelta;
    guardPassRate: MetricDelta;
    routingAccuracy: MetricDelta;
    toolAccuracy: MetricDelta;
    guardrailPassRate: MetricDelta;
    qualityScore: MetricDelta;
    decisionLatencyP50Ms: MetricDelta;
    agentWeightedUsdPerMin: MetricDelta;
  };
  counts: {
    fixed: number;
    regressed: number;
    stillFailing: number;
    unchangedPass: number;
  };
  hardGuardrailRegressed: boolean;
  recommendation: "approve_recommended" | "review_carefully" | "reject_recommended";
  caseDeltas: PRCaseDelta[];
}

export interface PRRecord {
  prId: string;
  number: number;
  projectId: string;
  title: string;
  description: string;
  sourceBranch: string;
  targetBranch: string;
  baseCommitSha: string;
  headCommitSha: string;
  status: "open" | "approved" | "merged" | "rejected";
  iteration: number;
  createdAt: string;
  updatedAt: string;
  approvedBy?: string;
  approvedAt?: string;
  mergedTag?: string;
  proposal?: {
    id: string;
    title: string;
    diagnosisSummary: string;
    summary?: string;
    strategy: string;
    expectedImpact: string;
    regressionRisks: string[];
    rootCauses?: Array<{
      category: string;
      caseIds: string[];
      description: string;
    }>;
    patches: Array<Record<string, unknown>>;
  };
  diffStat: string;
  diffText: string;
  changedFiles: string[];
  spoilerCheckPassed: boolean;
  comparison?: PRComparisonReport;
  remotePrUrl?: string;
}

export interface ImprovementJob {
  jobId: string;
  projectId: string;
  status: "running" | "completed" | "stopped" | "failed";
  evalMode: EvalMode;
  maxIterations: number;
  targetPassRate: number;
  minDeltaPassRate: number;
  maxBudgetUsd: number;
  spentUsd: number;
  baselineRunId?: string;
  bestPrId?: string;
  stopReason?: string;
  createdAt: string;
  updatedAt: string;
  iterations: Array<{
    iteration: number;
    prId: string;
    proposalTitle: string;
    baselinePassRate: number;
    candidatePassRate: number;
    deltaPassRate: number;
    acceptedAsNextBase: boolean;
    reason: string;
  }>;
}

export interface ImprovementEvent {
  type:
    | "job_started"
    | "baseline_evaluated"
    | "iteration_diagnosed"
    | "proposal_generated"
    | "pr_created"
    | "pr_compared"
    | "job_finished";
  jobId?: string;
  projectId?: string;
  iteration?: number;
  maxIterations?: number;
  summary?: EvalRunSummary;
  diagnosis?: {
    totalFailedCases: number;
    optimizeFailedCount: number;
    guardFailedCount: number;
    summary: string;
    clusters: Array<{ category: string; caseIds: string[]; description: string }>;
  };
  proposal?: {
    title: string;
    summary: string;
    strategy: string;
    expectedImpact: string;
  };
  pr?: PRRecord;
  comparison?: PRComparisonReport;
  acceptedAsNextBase?: boolean;
  reason?: string;
  job?: ImprovementJob;
  bestPrId?: string;
}

export interface CanaryVersion {
  tag: string;
  commitSha: string;
  prId?: string;
  createdAt: string;
  notes: string;
}

export interface CanaryMetricBucket {
  sessions: number;
  turns: number;
  seatSwitches: number;
  toolCalls: number;
  toolErrors: number;
  escalations: number;
  totalDecisionLatencyMs: number;
  totalUsd: number;
}

export interface CanaryAuditEntry {
  timestamp: string;
  action: "init" | "start_canary" | "update_weight" | "promote" | "rollback";
  actor: string;
  fromWeight: number;
  toWeight: number;
  stableTag: string;
  canaryTag?: string;
  note?: string;
}

export interface CanaryRolloutState {
  projectId: string;
  status: "stable_only" | "canary_active" | "rolled_back";
  stableVersion: CanaryVersion;
  canaryVersion?: CanaryVersion;
  canaryWeightPercent: number;
  versions: CanaryVersion[];
  metrics: {
    stable: CanaryMetricBucket;
    canary: CanaryMetricBucket;
  };
  history: CanaryAuditEntry[];
  updatedAt: string;
}
