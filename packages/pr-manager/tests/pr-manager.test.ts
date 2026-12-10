import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BlueprintSchema, type Blueprint, type EvalRunSummary } from "@cc-onboarding/shared";
import { BlueprintPRManager, buildPRComparisonReport } from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function makeBlueprint(version: string, criteriaSuffix = ""): Blueprint {
  const now = new Date().toISOString();
  return BlueprintSchema.parse({
    id: "proj-test",
    name: "测试呼叫中心",
    domain: "automotive",
    version,
    createdAt: now,
    updatedAt: now,
    defaultSeatId: "sales",
    seats: [
      {
        id: "sales",
        name: "售前坐席",
        description: "售前咨询",
        decisionCriteria: `客户询问车型与试驾${criteriaSuffix}`,
        promptMarkdown: [
          "## 【身份与背景】\n客服专员",
          "## 【可用工具】\n无",
          "## 【对话准则】\n礼貌专业",
          "## 【交接与边界】\n必要时交接"
        ].join("\n"),
        toolNames: [],
        slots: [],
        allowedTransitions: [],
        escalationRules: [],
        guardrails: [],
        keywords: ["试驾"]
      }
    ],
    tools: [],
    evalCases: []
  });
}

function makeSummary(runId: string, passRate: number, guardPassRate: number): EvalRunSummary {
  const now = new Date().toISOString();
  return {
    runId,
    projectId: "proj-test",
    blueprintRef: "main",
    mode: "routing-eval",
    providerMode: "offline",
    model: "gpt-realtime-2.1",
    voiceName: "zh-CN-Xiaoke:DragonHDFlashLatestNeural",
    decisionDeployment: "Microsoft-Decision-1",
    createdAt: now,
    completedAt: now,
    totalCases: 2,
    passedCases: (passRate >= 1 ? 1 : 0) + (guardPassRate >= 1 ? 1 : 0),
    passRate: (passRate + guardPassRate) / 2,
    optimizePassRate: passRate,
    guardPassRate,
    routingAccuracy: (passRate + guardPassRate) / 2,
    toolAccuracy: 1,
    guardrailPassRate: guardPassRate,
    qualityScore: (passRate + guardPassRate) / 2,
    decisionLatencyP50Ms: 120,
    decisionLatencyP95Ms: 210,
    ttfaMedianMs: 420,
    agentTotalUsd: 0.05,
    agentWeightedUsdPerMin: 0.04,
    agentMedianUsdPerMin: 0.04,
    agentMinUsdPerMin: 0.03,
    agentMaxUsdPerMin: 0.05,
    simulatorTotalUsd: 0,
    usageTotals: {
      textInput: 200,
      cachedTextInput: 100,
      audioInput: 200,
      cachedAudioInput: 0,
      textOutput: 100,
      audioOutput: 200
    },
    costShareByCategory: { audioOutput: 0.6, audioInput: 0.4 },
    confusionMatrix: { sales: { sales: 2 } },
    overlapFailureCount: 0,
    smokePassed: true,
    results: [
      {
        caseId: "case-opt-1",
        repeatIndex: 0,
        split: "optimize",
        mode: "routing-eval",
        status: passRate >= 1 ? "pass" : "fail_routing",
        failureCategories: passRate >= 1 ? [] : ["MISROUTED_SEAT"],
        routingAccuracy: passRate,
        toolAccuracy: 1,
        guardrailPassRate: 1,
        qualityScore: passRate,
        decisionLatencyMedianMs: 110,
        conversationDurationMs: 30000,
        agentUsage: {
          textInput: 100,
          cachedTextInput: 50,
          audioInput: 100,
          cachedAudioInput: 0,
          textOutput: 50,
          audioOutput: 100
        },
        agentTotalUsd: 0.025,
        agentUsdPerMin: 0.05,
        simulatorTotalUsd: 0,
        routingTraces: [],
        toolTraces: [],
        transcript: [],
        guardrailChecks: [],
        notes: []
      },
      {
        caseId: "case-guard-1",
        repeatIndex: 0,
        split: "guard",
        mode: "routing-eval",
        status: guardPassRate >= 1 ? "pass" : "fail_guardrail",
        failureCategories: guardPassRate >= 1 ? [] : ["GUARDRAIL_VIOLATION"],
        routingAccuracy: 1,
        toolAccuracy: 1,
        guardrailPassRate: guardPassRate,
        qualityScore: guardPassRate,
        decisionLatencyMedianMs: 120,
        conversationDurationMs: 30000,
        agentUsage: {
          textInput: 100,
          cachedTextInput: 50,
          audioInput: 100,
          cachedAudioInput: 0,
          textOutput: 50,
          audioOutput: 100
        },
        agentTotalUsd: 0.025,
        agentUsdPerMin: 0.05,
        simulatorTotalUsd: 0,
        routingTraces: [],
        toolTraces: [],
        transcript: [],
        guardrailChecks: [],
        notes: []
      }
    ]
  };
}

describe("@cc-onboarding/pr-manager", () => {
  it("initializes repo, creates isolated worktree PR with git diff, compares and merges with human confirmation", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "cc-pr-test-"));
    tempDirs.push(tmp);

    const mgr = new BlueprintPRManager({ rootDataDir: tmp });
    const init = await mgr.initProjectRepo("proj-test", makeBlueprint("0.1.0"));
    expect(init.commitSha.length).toBeGreaterThan(10);

    const candidateBp = makeBlueprint("0.1.1", "；增加试驾空档判定规则");
    const pr = await mgr.createPR({
      projectId: "proj-test",
      title: "Refine sales decision criteria",
      description: "Improve routing accuracy on test-drive utterances",
      candidateBlueprint: candidateBp
    });

    expect(pr.status).toBe("open");
    expect(pr.diffText).toContain("增加试驾空档判定规则");
    expect(pr.changedFiles.length).toBeGreaterThan(0);

    // Ensure main branch was untouched while PR is open
    const mainBp = await mgr.readMainBlueprint("proj-test");
    expect(mainBp.version).toBe("0.1.0");

    // Verify worktree checkout reads candidate version
    const wtVersion = await mgr.withWorktree("proj-test", pr.sourceBranch, async (_dir, bp) => bp.version);
    expect(wtVersion).toBe("0.1.1");

    // Verify guard regression produces reject_recommended + hardGuardrailRegressed
    const badReport = buildPRComparisonReport({
      pr,
      baseline: makeSummary("base", 0.0, 1.0),
      candidate: makeSummary("cand-bad", 1.0, 0.0),
      spoilerCheckPassed: true
    });
    expect(badReport.recommendation).toBe("reject_recommended");
    expect(badReport.hardGuardrailRegressed).toBe(true);

    // Verify clean improvement produces approve_recommended
    const goodReport = buildPRComparisonReport({
      pr,
      baseline: makeSummary("base", 0.0, 1.0),
      candidate: makeSummary("cand-good", 1.0, 1.0),
      spoilerCheckPassed: true
    });
    expect(goodReport.recommendation).toBe("approve_recommended");
    expect(goodReport.counts.fixed).toBe(1);
    expect(goodReport.hardGuardrailRegressed).toBe(false);
    await mgr.attachComparisonReport("proj-test", pr.prId, goodReport);

    // Reject empty approvedBy
    await expect(
      mgr.mergePR({ projectId: "proj-test", prId: pr.prId, approvedBy: "" })
    ).rejects.toThrow(/Human confirmation required/);

    const merged = await mgr.mergePR({
      projectId: "proj-test",
      prId: pr.prId,
      approvedBy: "shawn"
    });
    expect(merged.pr.status).toBe("merged");
    expect(merged.releaseTag).toContain("v-pr-pr-001");

    const updatedMain = await mgr.readMainBlueprint("proj-test");
    expect(updatedMain.version).toBe("0.1.1");
  });
});
