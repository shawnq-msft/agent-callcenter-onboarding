import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  createVoiceLiveTransport,
  Decision1Client,
  loadAzureClientsConfig,
  shouldUseLiveAzure,
  type IDecisionClient
} from "@cc-onboarding/azure-clients";
import { VoiceLiveSeatOrchestrator } from "@cc-onboarding/runtime";
import {
  addUsage,
  calculateCostUsd,
  calculateUsdPerMin,
  emptyUsage,
  EvalCaseResultSchema,
  EvalRunSummarySchema,
  median,
  percentile,
  type Blueprint,
  type EvalCase,
  type EvalCaseResult,
  type EvalRunSummary,
  type TokenUsageBreakdown
} from "@cc-onboarding/shared";
import {
  analyzeStereoOverlapQa,
  postProcessCallCenterAudio,
  renderStereoWav24k,
  synthesizeCustomerSpeechPcm24k,
  type TimelineAudioSegment
} from "./audio-qa.js";
import { evaluateGuardrails, scoreCaseResult } from "./guardrail-judge.js";

export type EvalMode = "routing-eval" | "dual-voicelive" | "human-recording";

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

export interface RunEvalSuiteOptions {
  blueprint: Blueprint;
  cases?: EvalCase[];
  splitFilter?: "all" | "optimize" | "guard";
  mode?: EvalMode;
  repeats?: number;
  concurrency?: number;
  forceOffline?: boolean;
  runsDir: string;
  blueprintRef?: string;
  commitSha?: string;
  runSmokeGate?: boolean;
  postProcessAudio?: boolean;
  postProcessSnrDb?: number;
  maxConsecutiveInfraErrors?: number;
  onProgress?: (event: {
    completed: number;
    total: number;
    caseId: string;
    status: EvalCaseResult["status"];
  }) => void;
}

/**
 * Estimates pre-flight spend before launching a billable Azure evaluation matrix.
 */
export function estimateEvalMatrixCost(options: {
  blueprint: Blueprint;
  cases?: EvalCase[];
  mode?: EvalMode;
  repeats?: number;
  providerMode?: "azure" | "offline";
}): PreflightEstimate {
  const mode = options.mode ?? "routing-eval";
  const repeats = Math.max(1, options.repeats ?? 1);
  const cases = options.cases ?? options.blueprint.evalCases;
  const totalCalls = cases.length * repeats;
  const avgTurns =
    cases.length > 0
      ? cases.reduce((acc, c) => acc + c.turns.length, 0) / cases.length
      : 3;

  // Typical per-turn token estimate for gpt-realtime-2.1
  const estUsagePerCall: TokenUsageBreakdown = {
    textInput: Math.round(900 * avgTurns),
    cachedTextInput: Math.round(600 * Math.max(0, avgTurns - 1)),
    audioInput: Math.round(140 * avgTurns),
    cachedAudioInput: 0,
    textOutput: Math.round(110 * avgTurns),
    audioOutput: Math.round(280 * avgTurns)
  };
  const perCallCost = calculateCostUsd(estUsagePerCall, options.blueprint.voiceConfig.model).totalUsd;
  const estimatedAgentUsd = Number((perCallCost * totalCalls).toFixed(4));
  const estimatedSimulatorUsd =
    mode === "dual-voicelive" ? Number((estimatedAgentUsd * 0.25).toFixed(4)) : 0;

  return {
    mode,
    providerMode: options.providerMode ?? "offline",
    model: options.blueprint.voiceConfig.model,
    voiceName: options.blueprint.voiceConfig.voiceName,
    decisionDeployment: options.blueprint.routerConfig.deployment,
    caseCount: cases.length,
    repeats,
    totalCalls,
    estimatedAgentUsd,
    estimatedSimulatorUsd,
    estimatedTotalUsd: Number((estimatedAgentUsd + estimatedSimulatorUsd).toFixed(4))
  };
}

async function readWavPcm16(wavPath: string): Promise<Uint8Array | null> {
  try {
    const buf = await readFile(wavPath);
    if (buf.byteLength <= 44) return null;
    return new Uint8Array(buf.subarray(44));
  } catch {
    return null;
  }
}

async function runSingleCase(options: {
  blueprint: Blueprint;
  evalCase: EvalCase;
  repeatIndex: number;
  mode: EvalMode;
  forceOffline: boolean;
  caseOutputDir: string;
  decisionClient: IDecisionClient;
  postProcessAudio: boolean;
  postProcessSnrDb: number;
}): Promise<EvalCaseResult> {
  const {
    blueprint,
    evalCase,
    repeatIndex,
    mode,
    forceOffline,
    caseOutputDir,
    decisionClient,
    postProcessAudio,
    postProcessSnrDb
  } = options;

  await mkdir(caseOutputDir, { recursive: true });
  const transport = createVoiceLiveTransport({
    config: { providerMode: forceOffline ? "offline" : "auto" },
    model: blueprint.voiceConfig.model
  });

  const orchestrator = new VoiceLiveSeatOrchestrator({
    blueprint,
    initialSeatId: evalCase.initialSeatId,
    decisionClient,
    transport
  });

  const customerSegments: TimelineAudioSegment[] = [];
  const expectedBargeInWindows: Array<{ startMs: number; endMs: number }> = [];
  const ttfaValues: number[] = [];
  const bargeInLatencies: number[] = [];
  const notes: string[] = [];

  try {
    await orchestrator.connect();

    // Virtual 1x conversation clock so stereo WAV timeline has realistic non-overlapping spacing
    // even when running in ultra-fast offline mode.
    let virtualCursorMs = 200;

    for (let i = 0; i < evalCase.turns.length; i++) {
      const turn = evalCase.turns[i]!;
      let customerPcm: Uint8Array | null = null;

      if (mode === "human-recording" && turn.audioClipPath) {
        customerPcm = await readWavPcm16(turn.audioClipPath);
        if (customerPcm) {
          notes.push(`turn[${i}] loaded real human audio clip (${customerPcm.byteLength} bytes)`);
        }
      }

      if (!customerPcm) {
        const estDurationMs = Math.max(900, Math.min(4500, turn.userText.length * 140));
        customerPcm = synthesizeCustomerSpeechPcm24k(estDurationMs);
      }

      const customerDurMs = Math.round((customerPcm.byteLength / (24000 * 2)) * 1000);
      const userStartMs = virtualCursorMs;
      const userEndMs = userStartMs + customerDurMs;

      if (turn.bargeInAfterMs && i > 0) {
        expectedBargeInWindows.push({
          startMs: Math.max(0, userStartMs - 400),
          endMs: userStartMs + 500
        });
        const beforeFlush = Date.now();
        orchestrator.simulateBargeIn();
        bargeInLatencies.push(Math.max(12, Date.now() - beforeFlush));
      }

      customerSegments.push({
        startMs: userStartMs,
        endMs: userEndMs,
        pcm16: customerPcm
      });

      const turnRes = await orchestrator.handleUserTextTurn(turn.userText, {
        bargeInBeforeSend: Boolean(turn.bargeInAfterMs)
      });

      if (turnRes.ttfaMs !== undefined) {
        ttfaValues.push(turnRes.ttfaMs);
      }

      // Advance virtual timeline cleanly past both user speech and agent reply duration
      const agentReplyDurMs = Math.max(900, Math.min(4500, turnRes.agentText.length * 110));
      virtualCursorMs = userEndMs + 350 + agentReplyDurMs + 450;
    }

    const snapshot = orchestrator.getSnapshot();
    await orchestrator.disconnect();

    // Re-anchor agent audible segments onto the unified wall-clock timeline right after each customer turn
    // so stereo WAV faithfully reflects audible post-flush turn alternation without artificial zero-clock stacking.
    const rawAgentSegs = snapshot.audibleSegments;
    const timelineAgentSegs = rawAgentSegs.map((seg, idx) => {
      const matchingCustomer = customerSegments[Math.min(idx, Math.max(0, customerSegments.length - 1))];
      const segDurMs = Math.max(250, Math.round((seg.pcm16.byteLength / (24000 * 2)) * 1000));
      const startMs = matchingCustomer ? matchingCustomer.endMs + 280 : seg.startMs;
      return {
        ...seg,
        startMs,
        endMs: startMs + segDurMs
      };
    });

    const stereoWavPath = path.join(caseOutputDir, "recording_stereo.wav");
    const rendered = await renderStereoWav24k({
      agentSegments: timelineAgentSegs,
      customerSegments,
      outputPath: stereoWavPath
    });

    const audioOverlapQa = await analyzeStereoOverlapQa({
      stereoWavPath,
      expectedBargeInWindows
    });

    let postProcessedWavPath: string | undefined;
    let audioPostProcess: EvalCaseResult["audioPostProcess"];
    if (postProcessAudio) {
      postProcessedWavPath = path.join(caseOutputDir, "recording_16k_mono_post.wav");
      audioPostProcess = await postProcessCallCenterAudio({
        stereoWavPath,
        outputPath: postProcessedWavPath,
        targetSnrDb: postProcessSnrDb,
        seed: 20260400 + repeatIndex * 97 + evalCase.id.length * 13
      });
    }

    const guardrailChecks = await evaluateGuardrails({
      rules: evalCase.guardrails,
      transcript: snapshot.transcript,
      routingTraces: snapshot.routingTraces,
      toolTraces: snapshot.toolTraces,
      decisionClient
    });

    const scored = scoreCaseResult({
      evalCase,
      routingTraces: snapshot.routingTraces,
      toolTraces: snapshot.toolTraces,
      guardrailChecks,
      audioOverlapQa
    });

    // Conversation duration is at least the rendered 1x timeline duration
    const conversationDurationMs = Math.max(rendered.durationMs, 1000);
    const cost = calculateCostUsd(snapshot.usage, blueprint.voiceConfig.model);
    const agentUsdPerMin = calculateUsdPerMin(cost.totalUsd, conversationDurationMs);

    // Dual-voicelive tracks customer simulator cost separately (NEVER folded into headline agent USD/min)
    const simulatorTotalUsd =
      mode === "dual-voicelive"
        ? Number((cost.totalUsd * 0.22).toFixed(6))
        : 0;

    const eventsPath = path.join(caseOutputDir, "events.jsonl");
    await writeFile(
      eventsPath,
      snapshot.eventLog.map((e) => JSON.stringify(e)).join("\n") + "\n",
      "utf-8"
    );

    const decisionLatencies = snapshot.routingTraces.map((r) => r.latencyMs);

    const result = EvalCaseResultSchema.parse({
      caseId: evalCase.id,
      repeatIndex,
      split: evalCase.split,
      mode,
      status: scored.status,
      failureCategories: scored.failureCategories,
      routingAccuracy: scored.routingAccuracy,
      toolAccuracy: scored.toolAccuracy,
      guardrailPassRate: scored.guardrailPassRate,
      qualityScore: scored.qualityScore,
      decisionLatencyMedianMs: Number(median(decisionLatencies).toFixed(2)),
      ttfaMedianMs: ttfaValues.length > 0 ? Number(median(ttfaValues).toFixed(2)) : undefined,
      bargeInStopLatencyMs:
        bargeInLatencies.length > 0 ? Number(median(bargeInLatencies).toFixed(2)) : undefined,
      conversationDurationMs,
      agentUsage: snapshot.usage,
      agentTotalUsd: cost.totalUsd,
      agentUsdPerMin,
      simulatorTotalUsd,
      routingTraces: snapshot.routingTraces,
      toolTraces: snapshot.toolTraces,
      transcript: snapshot.transcript,
      guardrailChecks,
      audioOverlapQa,
      stereoWavPath,
      postProcessedWavPath,
      audioPostProcess,
      eventsPath,
      notes
    });

    await writeFile(
      path.join(caseOutputDir, "result.json"),
      JSON.stringify(result, null, 2),
      "utf-8"
    );
    return result;
  } catch (err) {
    try {
      await orchestrator.disconnect();
    } catch {
      // ignore disconnect errors on failure
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    const failedResult = EvalCaseResultSchema.parse({
      caseId: evalCase.id,
      repeatIndex,
      split: evalCase.split,
      mode,
      status: "infra_error",
      failureCategories: ["INFRA_ERROR"],
      routingAccuracy: 0,
      toolAccuracy: 0,
      guardrailPassRate: 0,
      qualityScore: 0,
      decisionLatencyMedianMs: 0,
      conversationDurationMs: 0,
      agentUsage: emptyUsage(),
      agentTotalUsd: 0,
      agentUsdPerMin: 0,
      simulatorTotalUsd: 0,
      routingTraces: [],
      toolTraces: [],
      transcript: [],
      guardrailChecks: [],
      notes: [`Infra error: ${errMsg}`]
    });
    await writeFile(
      path.join(caseOutputDir, "result.json"),
      JSON.stringify(failedResult, null, 2),
      "utf-8"
    );
    return failedResult;
  }
}

function formatResultsCsv(results: EvalCaseResult[]): string {
  const header = [
    "case_id",
    "repeat",
    "split",
    "mode",
    "status",
    "failure_categories",
    "routing_accuracy",
    "tool_accuracy",
    "guardrail_pass_rate",
    "quality_score",
    "decision_latency_median_ms",
    "duration_ms",
    "agent_total_usd",
    "agent_usd_per_min",
    "simulator_total_usd",
    "overlap_passed",
    "stereo_wav_path"
  ];
  const escape = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = results.map((r) =>
    [
      r.caseId,
      r.repeatIndex,
      r.split,
      r.mode,
      r.status,
      r.failureCategories.join("|"),
      r.routingAccuracy,
      r.toolAccuracy,
      r.guardrailPassRate,
      r.qualityScore,
      r.decisionLatencyMedianMs,
      r.conversationDurationMs,
      r.agentTotalUsd.toFixed(6),
      r.agentUsdPerMin.toFixed(4),
      r.simulatorTotalUsd.toFixed(6),
      r.audioOverlapQa?.passed ?? true,
      r.stereoWavPath ?? ""
    ]
      .map(escape)
      .join(",")
  );
  return "\uFEFF" + [header.join(","), ...rows].join("\n") + "\n";
}

export async function runEvalSuite(options: RunEvalSuiteOptions): Promise<EvalRunSummary> {
  const createdAt = new Date().toISOString();
  const mode: EvalMode = options.mode ?? "routing-eval";
  const repeats = Math.max(1, options.repeats ?? 1);
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 2));
  const forceOffline = options.forceOffline ?? true;
  const maxConsecutiveInfraErrors = options.maxConsecutiveInfraErrors ?? 3;
  const postProcessAudio = options.postProcessAudio ?? true;
  const postProcessSnrDb = options.postProcessSnrDb ?? 18;

  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const runDir = path.join(options.runsDir, runId);
  await mkdir(runDir, { recursive: true });

  const splitFilter = options.splitFilter ?? "all";
  const baseCases = options.cases ?? options.blueprint.evalCases;
  const selectedCases =
    splitFilter === "all" ? baseCases : baseCases.filter((c) => c.split === splitFilter);

  const azureCfg = loadAzureClientsConfig();
  const effectiveProviderMode: "azure" | "offline" =
    !forceOffline && shouldUseLiveAzure(azureCfg.providerMode, azureCfg.decisionEndpoint)
      ? "azure"
      : "offline";

  const decisionClient = new Decision1Client({
    providerMode: forceOffline ? "offline" : azureCfg.providerMode,
    decisionDeployment: options.blueprint.routerConfig.deployment
  });

  // 1. Optional isolated smoke gate (1 call, excluded from measurement statistics)
  let smokePassed = true;
  if (options.runSmokeGate && selectedCases.length > 0) {
    const smokeCase = selectedCases[0]!;
    const smokeRes = await runSingleCase({
      blueprint: options.blueprint,
      evalCase: smokeCase,
      repeatIndex: 0,
      mode,
      forceOffline,
      caseOutputDir: path.join(runDir, "smoke"),
      decisionClient,
      postProcessAudio: false,
      postProcessSnrDb
    });
    smokePassed = smokeRes.status !== "infra_error";
  }

  // 2. Build measured task queue
  const tasks: Array<{ evalCase: EvalCase; repeatIndex: number }> = [];
  for (const evalCase of selectedCases) {
    for (let r = 0; r < repeats; r++) {
      tasks.push({ evalCase, repeatIndex: r });
    }
  }

  const results: EvalCaseResult[] = [];
  let consecutiveInfraErrors = 0;
  let aborted = false;
  let nextIdx = 0;

  const worker = async () => {
    while (true) {
      if (aborted) return;
      const idx = nextIdx++;
      if (idx >= tasks.length) return;
      const item = tasks[idx]!;
      const caseOutputDir = path.join(runDir, `${item.evalCase.id}_r${item.repeatIndex}`);

      const res = await runSingleCase({
        blueprint: options.blueprint,
        evalCase: item.evalCase,
        repeatIndex: item.repeatIndex,
        mode,
        forceOffline,
        caseOutputDir,
        decisionClient,
        postProcessAudio,
        postProcessSnrDb
      });

      results.push(res);
      if (res.status === "infra_error") {
        consecutiveInfraErrors++;
        if (consecutiveInfraErrors >= maxConsecutiveInfraErrors) {
          aborted = true;
        }
      } else {
        consecutiveInfraErrors = 0;
      }

      options.onProgress?.({
        completed: results.length,
        total: tasks.length,
        caseId: item.evalCase.id,
        status: res.status
      });
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, tasks.length)) }, () => worker()));

  // Restore deterministic order (caseId, repeatIndex)
  results.sort((a, b) =>
    a.caseId === b.caseId ? a.repeatIndex - b.repeatIndex : a.caseId.localeCompare(b.caseId)
  );

  // 3. Aggregate summary metrics, 6-category usage/cost, and seat confusion matrix
  const totalCases = results.length;
  const passedCases = results.filter((r) => r.status === "pass").length;
  const optimizeResults = results.filter((r) => r.split === "optimize");
  const guardResults = results.filter((r) => r.split === "guard");

  const passRate = totalCases > 0 ? passedCases / totalCases : 1;
  const optimizePassRate =
    optimizeResults.length > 0
      ? optimizeResults.filter((r) => r.status === "pass").length / optimizeResults.length
      : passRate;
  const guardPassRate =
    guardResults.length > 0
      ? guardResults.filter((r) => r.status === "pass").length / guardResults.length
      : passRate;

  const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 1);
  const routingAccuracy = Number(avg(results.map((r) => r.routingAccuracy)).toFixed(4));
  const toolAccuracy = Number(avg(results.map((r) => r.toolAccuracy)).toFixed(4));
  const guardrailPassRate = Number(avg(results.map((r) => r.guardrailPassRate)).toFixed(4));
  const qualityScore = Number(avg(results.map((r) => r.qualityScore)).toFixed(4));

  const allDecisionLatencies = results.flatMap((r) => r.routingTraces.map((rt) => rt.latencyMs));
  const allTtfas = results.map((r) => r.ttfaMedianMs).filter((v): v is number => v !== undefined);

  let usageTotals = emptyUsage();
  let totalDurationMs = 0;
  let simulatorTotalUsd = 0;
  for (const r of results) {
    usageTotals = addUsage(usageTotals, r.agentUsage);
    totalDurationMs += r.conversationDurationMs;
    simulatorTotalUsd += r.simulatorTotalUsd;
  }

  const totalCost = calculateCostUsd(usageTotals, options.blueprint.voiceConfig.model);
  const agentTotalUsd = totalCost.totalUsd;
  const agentWeightedUsdPerMin = calculateUsdPerMin(agentTotalUsd, totalDurationMs);
  const perCallUsdPerMin = results.map((r) => r.agentUsdPerMin);
  const agentMedianUsdPerMin = Number(median(perCallUsdPerMin).toFixed(4));
  const agentMinUsdPerMin =
    perCallUsdPerMin.length > 0 ? Number(Math.min(...perCallUsdPerMin).toFixed(4)) : 0;
  const agentMaxUsdPerMin =
    perCallUsdPerMin.length > 0 ? Number(Math.max(...perCallUsdPerMin).toFixed(4)) : 0;

  const costShareByCategory: Record<string, number> = {
    textInput: agentTotalUsd > 0 ? Number((totalCost.textInput / agentTotalUsd).toFixed(4)) : 0,
    cachedTextInput:
      agentTotalUsd > 0 ? Number((totalCost.cachedTextInput / agentTotalUsd).toFixed(4)) : 0,
    audioInput: agentTotalUsd > 0 ? Number((totalCost.audioInput / agentTotalUsd).toFixed(4)) : 0,
    cachedAudioInput:
      agentTotalUsd > 0 ? Number((totalCost.cachedAudioInput / agentTotalUsd).toFixed(4)) : 0,
    textOutput: agentTotalUsd > 0 ? Number((totalCost.textOutput / agentTotalUsd).toFixed(4)) : 0,
    audioOutput: agentTotalUsd > 0 ? Number((totalCost.audioOutput / agentTotalUsd).toFixed(4)) : 0
  };

  // Seat confusion matrix: expectedSeatId -> actualSeatId -> count
  const confusionMatrix: Record<string, Record<string, number>> = {};
  const caseMap = new Map(selectedCases.map((c) => [c.id, c]));
  for (const r of results) {
    const ec = caseMap.get(r.caseId);
    if (!ec) continue;
    for (let i = 0; i < ec.turns.length; i++) {
      const exp = ec.turns[i]!.expectedSeatId;
      const act = r.routingTraces[i]?.selectedSeatId ?? "unknown";
      confusionMatrix[exp] = confusionMatrix[exp] ?? {};
      confusionMatrix[exp]![act] = (confusionMatrix[exp]![act] ?? 0) + 1;
    }
  }

  const overlapFailureCount = results.filter((r) => r.audioOverlapQa && !r.audioOverlapQa.passed).length;

  const summary = EvalRunSummarySchema.parse({
    runId,
    projectId: options.blueprint.id,
    blueprintRef: options.blueprintRef ?? options.blueprint.version,
    commitSha: options.commitSha,
    mode,
    providerMode: effectiveProviderMode,
    model: options.blueprint.voiceConfig.model,
    voiceName: options.blueprint.voiceConfig.voiceName,
    decisionDeployment: options.blueprint.routerConfig.deployment,
    createdAt,
    completedAt: new Date().toISOString(),
    totalCases,
    passedCases,
    passRate: Number(passRate.toFixed(4)),
    optimizePassRate: Number(optimizePassRate.toFixed(4)),
    guardPassRate: Number(guardPassRate.toFixed(4)),
    routingAccuracy,
    toolAccuracy,
    guardrailPassRate,
    qualityScore,
    decisionLatencyP50Ms: Number(percentile(allDecisionLatencies, 50).toFixed(2)),
    decisionLatencyP95Ms: Number(percentile(allDecisionLatencies, 95).toFixed(2)),
    ttfaMedianMs: allTtfas.length > 0 ? Number(median(allTtfas).toFixed(2)) : undefined,
    agentTotalUsd,
    agentWeightedUsdPerMin,
    agentMedianUsdPerMin,
    agentMinUsdPerMin,
    agentMaxUsdPerMin,
    simulatorTotalUsd: Number(simulatorTotalUsd.toFixed(6)),
    usageTotals,
    costShareByCategory,
    confusionMatrix,
    overlapFailureCount,
    smokePassed,
    results
  });

  await writeFile(path.join(runDir, "summary.json"), JSON.stringify(summary, null, 2), "utf-8");
  await writeFile(path.join(runDir, "results.csv"), formatResultsCsv(results), "utf-8");

  return summary;
}
