import {
  PRComparisonReportSchema,
  type EvalRunSummary,
  type PRComparisonReport,
  type PRRecord
} from "@cc-onboarding/shared";

export interface BuildComparisonInput {
  pr: Pick<PRRecord, "prId" | "sourceBranch" | "targetBranch" | "baseCommitSha" | "headCommitSha">;
  baseline: EvalRunSummary;
  candidate: EvalRunSummary;
  caseTitleMap?: Record<string, string>;
  spoilerCheckPassed: boolean;
}

function metricDelta(baseline: number, candidate: number, digits = 4) {
  return {
    baseline: Number(baseline.toFixed(digits)),
    candidate: Number(candidate.toFixed(digits)),
    delta: Number((candidate - baseline).toFixed(digits))
  };
}

export function buildPRComparisonReport(input: BuildComparisonInput): PRComparisonReport {
  const { pr, baseline, candidate, spoilerCheckPassed, caseTitleMap = {} } = input;

  const baseByKey = new Map(baseline.results.map((r) => [`${r.caseId}#${r.repeatIndex}`, r]));
  const caseDeltas: PRComparisonReport["caseDeltas"] = [];

  let fixed = 0;
  let regressed = 0;
  let stillFailing = 0;
  let unchangedPass = 0;
  let guardRegressed = false;

  for (const cand of candidate.results) {
    const key = `${cand.caseId}#${cand.repeatIndex}`;
    const base = baseByKey.get(key);
    const baseStatus = base?.status ?? "missing";
    const candStatus = cand.status;

    let outcome: PRComparisonReport["caseDeltas"][number]["outcome"];
    if (baseStatus !== "pass" && candStatus === "pass") {
      outcome = "FIXED";
      fixed++;
    } else if (baseStatus === "pass" && candStatus !== "pass") {
      outcome = "REGRESSED";
      regressed++;
      if (cand.split === "guard") guardRegressed = true;
    } else if (candStatus === "pass") {
      outcome = "UNCHANGED_PASS";
      unchangedPass++;
    } else {
      outcome = "STILL_FAILING";
      stillFailing++;
    }

    caseDeltas.push({
      caseId: cand.caseId,
      title: caseTitleMap[cand.caseId] ?? cand.caseId,
      split: cand.split,
      baselineStatus: baseStatus,
      candidateStatus: candStatus,
      outcome,
      routingDelta: Number((cand.routingAccuracy - (base?.routingAccuracy ?? 0)).toFixed(4)),
      toolDelta: Number((cand.toolAccuracy - (base?.toolAccuracy ?? 0)).toFixed(4)),
      guardrailDelta: Number((cand.guardrailPassRate - (base?.guardrailPassRate ?? 0)).toFixed(4)),
      notes: cand.notes.join("; ") || undefined
    });
  }

  const metrics = {
    passRate: metricDelta(baseline.passRate, candidate.passRate),
    optimizePassRate: metricDelta(baseline.optimizePassRate, candidate.optimizePassRate),
    guardPassRate: metricDelta(baseline.guardPassRate, candidate.guardPassRate),
    routingAccuracy: metricDelta(baseline.routingAccuracy, candidate.routingAccuracy),
    toolAccuracy: metricDelta(baseline.toolAccuracy, candidate.toolAccuracy),
    guardrailPassRate: metricDelta(baseline.guardrailPassRate, candidate.guardrailPassRate),
    qualityScore: metricDelta(baseline.qualityScore, candidate.qualityScore),
    decisionLatencyP50Ms: metricDelta(
      baseline.decisionLatencyP50Ms,
      candidate.decisionLatencyP50Ms,
      1
    ),
    agentWeightedUsdPerMin: metricDelta(
      baseline.agentWeightedUsdPerMin,
      candidate.agentWeightedUsdPerMin,
      6
    )
  };

  const hardGuardrailRegressed =
    !spoilerCheckPassed ||
    guardRegressed ||
    metrics.guardPassRate.delta < -0.0001 ||
    metrics.guardrailPassRate.delta < -0.0001 ||
    candidate.overlapFailureCount > baseline.overlapFailureCount;

  const improvedKeyMetric =
    metrics.passRate.delta > 0.0001 ||
    metrics.routingAccuracy.delta > 0.005 ||
    metrics.toolAccuracy.delta > 0.005 ||
    metrics.guardrailPassRate.delta > 0.005 ||
    metrics.qualityScore.delta > 0.01;

  let recommendation: PRComparisonReport["recommendation"] = "review_carefully";
  if (hardGuardrailRegressed) {
    recommendation = "reject_recommended";
  } else if (improvedKeyMetric && regressed === 0) {
    recommendation = "approve_recommended";
  }

  return PRComparisonReportSchema.parse({
    baselineRunId: baseline.runId,
    candidateRunId: candidate.runId,
    baselineRef: pr.targetBranch,
    candidateRef: pr.sourceBranch,
    metrics,
    counts: {
      fixed,
      regressed,
      stillFailing,
      unchangedPass
    },
    hardGuardrailRegressed,
    recommendation,
    caseDeltas
  });
}

export function formatPRComparisonMarkdown(
  pr: Pick<PRRecord, "prId" | "sourceBranch" | "targetBranch" | "baseCommitSha" | "headCommitSha">,
  report: PRComparisonReport
): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const signedPct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
  const m = report.metrics;

  return [
    `## PR 效果对比报告 (${pr.prId})`,
    `- **分支**: \`${pr.sourceBranch}\` → \`${pr.targetBranch}\` (\`${pr.baseCommitSha.slice(0, 7)}\` → \`${pr.headCommitSha.slice(0, 7)}\`)`,
    `- **推荐结论**: **${report.recommendation}** (${report.hardGuardrailRegressed ? "存在硬阻断回退" : "无硬阻断"})`,
    `- **用例变化**: 修复 ${report.counts.fixed} / 回退 ${report.counts.regressed} / 仍失败 ${report.counts.stillFailing} / 保持通过 ${report.counts.unchangedPass}`,
    "",
    "| 指标 | Baseline | Candidate (PR) | Delta |",
    "|---|---:|---:|---:|",
    `| 总体通过率 | ${pct(m.passRate.baseline)} | ${pct(m.passRate.candidate)} | ${signedPct(m.passRate.delta)} |`,
    `| Optimize 集通过率 | ${pct(m.optimizePassRate.baseline)} | ${pct(m.optimizePassRate.candidate)} | ${signedPct(m.optimizePassRate.delta)} |`,
    `| Guard 守护集通过率 | ${pct(m.guardPassRate.baseline)} | ${pct(m.guardPassRate.candidate)} | ${signedPct(m.guardPassRate.delta)} |`,
    `| 坐席路由准确率 | ${pct(m.routingAccuracy.baseline)} | ${pct(m.routingAccuracy.candidate)} | ${signedPct(m.routingAccuracy.delta)} |`,
    `| 工具调用准确率 | ${pct(m.toolAccuracy.baseline)} | ${pct(m.toolAccuracy.candidate)} | ${signedPct(m.toolAccuracy.delta)} |`,
    `| 合规护栏通过率 | ${pct(m.guardrailPassRate.baseline)} | ${pct(m.guardrailPassRate.candidate)} | ${signedPct(m.guardrailPassRate.delta)} |`,
    `| 综合质量分 | ${pct(m.qualityScore.baseline)} | ${pct(m.qualityScore.candidate)} | ${signedPct(m.qualityScore.delta)} |`,
    `| 路由延迟 P50 | ${Math.round(m.decisionLatencyP50Ms.baseline)}ms | ${Math.round(m.decisionLatencyP50Ms.candidate)}ms | ${m.decisionLatencyP50Ms.delta >= 0 ? "+" : ""}${Math.round(m.decisionLatencyP50Ms.delta)}ms |`,
    `| Agent USD/min (加权) | $${m.agentWeightedUsdPerMin.baseline.toFixed(4)} | $${m.agentWeightedUsdPerMin.candidate.toFixed(4)} | ${m.agentWeightedUsdPerMin.delta >= 0 ? "+" : ""}$${m.agentWeightedUsdPerMin.delta.toFixed(4)} |`
  ].join("\n");
}

