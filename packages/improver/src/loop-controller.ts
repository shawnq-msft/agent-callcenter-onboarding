import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FoundryLlmClient } from "@cc-onboarding/azure-clients";
import { runEvalSuite } from "@cc-onboarding/eval";
import { BlueprintPRManager, buildPRComparisonReport } from "@cc-onboarding/pr-manager";
import {
  ImprovementJobSchema,
  type Blueprint,
  type EvalRunSummary,
  type ImprovementJob,
  type ImprovementProposal,
  type PRComparisonReport,
  type PRRecord
} from "@cc-onboarding/shared";
import { diagnoseEvalFailures, type FailureDiagnosis } from "./diagnoser.js";
import { applyBlueprintPatches } from "./patch-applier.js";
import { proposeBlueprintImprovements } from "./proposer.js";

export type ImprovementEvent =
  | { type: "job_started"; jobId: string; projectId: string; maxIterations: number }
  | { type: "baseline_evaluated"; jobId: string; summary: EvalRunSummary }
  | { type: "iteration_diagnosed"; jobId: string; iteration: number; diagnosis: FailureDiagnosis }
  | { type: "proposal_generated"; jobId: string; iteration: number; proposal: ImprovementProposal }
  | { type: "pr_created"; jobId: string; iteration: number; pr: PRRecord }
  | {
      type: "pr_compared";
      jobId: string;
      iteration: number;
      pr: PRRecord;
      comparison: PRComparisonReport;
      acceptedAsNextBase: boolean;
      reason: string;
    }
  | { type: "job_finished"; job: ImprovementJob; bestPrId?: string };

export interface RecursiveImprovementOptions {
  projectId: string;
  prManager: BlueprintPRManager;
  runsDir: string;
  evalMode?: "routing-eval" | "dual-voicelive" | "human-recording";
  providerMode?: "azure" | "offline";
  maxIterations?: number;
  targetPassRate?: number;
  minDeltaPassRate?: number;
  maxBudgetUsd?: number;
  repeats?: number;
  maxNoGainStreak?: number;
  enableAudioPostProcess?: boolean;
  baselineSummary?: EvalRunSummary;
  llmClient?: FoundryLlmClient;
  onEvent?: (event: ImprovementEvent) => void;
}

export interface RecursiveImprovementResult {
  job: ImprovementJob;
  baselineSummary: EvalRunSummary;
  prs: PRRecord[];
  bestPr?: PRRecord;
}

export async function runRecursiveImprovement(
  options: RecursiveImprovementOptions
): Promise<RecursiveImprovementResult> {
  const {
    projectId,
    prManager,
    runsDir,
    evalMode = "routing-eval",
    providerMode = "offline",
    maxIterations = 3,
    targetPassRate = 0.95,
    minDeltaPassRate = 0.02,
    maxBudgetUsd = 5.0,
    repeats = 1,
    maxNoGainStreak = 2,
    enableAudioPostProcess = false,
    llmClient,
    onEvent
  } = options;

  const jobId = `imp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = new Date().toISOString();
  await mkdir(runsDir, { recursive: true });

  onEvent?.({ type: "job_started", jobId, projectId, maxIterations });

  const mainBlueprint: Blueprint = await prManager.readMainBlueprint(projectId);
  const caseTitleMap = Object.fromEntries(mainBlueprint.evalCases.map((c) => [c.id, c.title]));

  // 1. Evaluate or reuse current `main` baseline
  const baselineSummary =
    options.baselineSummary ??
    (await runEvalSuite({
      blueprint: mainBlueprint,
      mode: evalMode,
      forceOffline: providerMode === "offline",
      repeats,
      concurrency: 2,
      runSmokeGate: true,
      postProcessAudio: enableAudioPostProcess,
      runsDir,
      blueprintRef: "main"
    }));

  let spentUsd = baselineSummary.agentTotalUsd + baselineSummary.simulatorTotalUsd;
  onEvent?.({ type: "baseline_evaluated", jobId, summary: baselineSummary });

  const prs: PRRecord[] = [];
  const iterationLogs: ImprovementJob["iterations"] = [];

  let currentWorkingBlueprint = mainBlueprint;
  let currentWorkingSummary = baselineSummary;
  let bestPr: PRRecord | undefined;
  let bestPassRate = baselineSummary.passRate;
  let noGainStreak = 0;
  let stopReason = "max_iterations_reached";

  if (baselineSummary.passRate >= targetPassRate) {
    stopReason = "already_met_target";
  } else {
    for (let iteration = 1; iteration <= maxIterations; iteration++) {
      if (spentUsd >= maxBudgetUsd) {
        stopReason = "budget_exhausted";
        break;
      }

      // 2. Diagnose failure clusters on current working baseline
      const diagnosis = diagnoseEvalFailures(currentWorkingBlueprint, currentWorkingSummary);
      onEvent?.({ type: "iteration_diagnosed", jobId, iteration, diagnosis });

      if (diagnosis.totalFailedCases === 0) {
        stopReason = "all_cases_passed";
        break;
      }

      // 3. Propose surgical patches (unscripted, zero test-literal leakage)
      const proposal = await proposeBlueprintImprovements({
        blueprint: currentWorkingBlueprint,
        diagnosis,
        iteration,
        llmClient,
        providerMode
      });
      if (!proposal) {
        stopReason = "no_actionable_patches";
        break;
      }
      onEvent?.({ type: "proposal_generated", jobId, iteration, proposal });

      // 4. Apply patches immutably & run automated spoiler check
      const nextVersion = `${mainBlueprint.version.replace(/-iter\d+$/, "")}-iter${iteration}`;
      const applied = applyBlueprintPatches(
        currentWorkingBlueprint,
        proposal.patches,
        nextVersion
      );
      if (applied.appliedCount === 0) {
        stopReason = "patches_produced_no_diff";
        break;
      }

      // 5. Open an isolated Git PR branch targeting `main` (NEVER auto-merged!)
      const prDescription = [
        `### 诊断摘要`,
        proposal.diagnosisSummary,
        "",
        `### 优化策略`,
        proposal.strategy,
        "",
        `### 预期效果`,
        proposal.expectedImpact,
        "",
        `### 变更补丁 (${proposal.patches.length} 项)`,
        ...proposal.patches.map((p, idx) => `${idx + 1}. \`${p.op}\` — ${p.rationale}`),
        "",
        `> ⚠️ 本 PR 由递归自我改进引擎自动生成，**严禁自动合并或自动发布**，须由人工审阅 Diff 与 A/B 对比报告后点击确认合并。`
      ].join("\n");

      const createdPr = await prManager.createPR({
        projectId,
        title: proposal.title,
        description: prDescription,
        baseBranch: "main",
        iteration,
        proposal,
        spoilerCheckPassed: applied.spoilerReport.passed,
        candidateBlueprint: applied.blueprint
      });
      onEvent?.({ type: "pr_created", jobId, iteration, pr: createdPr });

      // 6. Evaluate candidate PR inside an isolated Git worktree
      const candidateSummary = await prManager.withWorktree(
        projectId,
        createdPr.sourceBranch,
        async (_worktreeDir, candidateBp) =>
          runEvalSuite({
            blueprint: candidateBp,
            mode: evalMode,
            forceOffline: providerMode === "offline",
            repeats,
            concurrency: 2,
            runSmokeGate: false,
            postProcessAudio: enableAudioPostProcess,
            runsDir,
            blueprintRef: createdPr.sourceBranch,
            commitSha: createdPr.headCommitSha
          })
      );

      spentUsd += candidateSummary.agentTotalUsd + candidateSummary.simulatorTotalUsd;

      // 7. Compute A/B PR comparison report against `main` baseline & attach to PR
      const comparison = buildPRComparisonReport({
        pr: createdPr,
        baseline: baselineSummary,
        candidate: candidateSummary,
        caseTitleMap,
        spoilerCheckPassed: applied.spoilerReport.passed
      });

      const updatedPr = await prManager.attachComparisonReport(
        projectId,
        createdPr.prId,
        comparison
      );
      prs.push(updatedPr);

      const deltaVsWorking = Number(
        (candidateSummary.passRate - currentWorkingSummary.passRate).toFixed(4)
      );
      const qualityDeltaVsWorking = Number(
        (candidateSummary.qualityScore - currentWorkingSummary.qualityScore).toFixed(4)
      );
      const guardSafe =
        applied.spoilerReport.passed &&
        !comparison.hardGuardrailRegressed &&
        candidateSummary.guardPassRate >= baselineSummary.guardPassRate - 0.0001;

      const acceptedAsNextBase =
        guardSafe && (deltaVsWorking >= minDeltaPassRate || qualityDeltaVsWorking >= 0.02);

      const reason = !guardSafe
        ? "存在 Guard 守护集回退或防泄题校验失败，不作为下一轮基线"
        : acceptedAsNextBase
          ? `通过率变化 ${deltaVsWorking >= 0 ? "+" : ""}${(deltaVsWorking * 100).toFixed(1)}%（综合质量 ${qualityDeltaVsWorking >= 0 ? "+" : ""}${(qualityDeltaVsWorking * 100).toFixed(1)}%），无 Guard 回退，采纳为下轮迭代基线`
          : `收益低于阈值 (ΔpassRate=${(deltaVsWorking * 100).toFixed(1)}%)`;

      iterationLogs.push({
        iteration,
        prId: updatedPr.prId,
        proposalTitle: proposal.title,
        baselinePassRate: currentWorkingSummary.passRate,
        candidatePassRate: candidateSummary.passRate,
        deltaPassRate: deltaVsWorking,
        acceptedAsNextBase,
        reason
      });

      onEvent?.({
        type: "pr_compared",
        jobId,
        iteration,
        pr: updatedPr,
        comparison,
        acceptedAsNextBase,
        reason
      });

      if (acceptedAsNextBase) {
        currentWorkingBlueprint = applied.blueprint;
        currentWorkingSummary = candidateSummary;
        noGainStreak = 0;
        if (candidateSummary.passRate >= bestPassRate) {
          bestPassRate = candidateSummary.passRate;
          bestPr = updatedPr;
        }
      } else {
        noGainStreak++;
        if (noGainStreak >= maxNoGainStreak) {
          stopReason = "no_further_gain";
          break;
        }
      }

      if (candidateSummary.passRate >= targetPassRate && guardSafe) {
        stopReason = "target_pass_rate_reached";
        break;
      }
    }
  }

  const job: ImprovementJob = ImprovementJobSchema.parse({
    jobId,
    projectId,
    status: "completed",
    evalMode,
    maxIterations,
    targetPassRate,
    minDeltaPassRate,
    maxBudgetUsd,
    spentUsd: Number(spentUsd.toFixed(6)),
    baselineRunId: baselineSummary.runId,
    bestPrId: bestPr?.prId,
    stopReason,
    createdAt,
    updatedAt: new Date().toISOString(),
    iterations: iterationLogs
  });

  await writeFile(
    path.join(runsDir, `${jobId}.json`),
    JSON.stringify(job, null, 2),
    "utf-8"
  );

  onEvent?.({ type: "job_finished", job, bestPrId: bestPr?.prId });

  return {
    job,
    baselineSummary,
    prs,
    bestPr
  };
}
