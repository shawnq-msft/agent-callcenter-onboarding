import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateCallCenterBlueprint } from "@cc-onboarding/blueprint-generator";
import { ingestDirectoryDataset } from "@cc-onboarding/ingestion";
import { calculateCostUsd } from "@cc-onboarding/shared";
import {
  analyzeStereoOverlapQa,
  containsUnnegatedPattern,
  estimateEvalMatrixCost,
  renderStereoWav24k,
  runEvalSuite,
  synthesizeCustomerSpeechPcm24k
} from "../src/index.js";

const DEMO_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "fixtures",
  "demo-callcenter"
);
const tmpDirs: string[] = [];

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("@cc-onboarding/eval", () => {
  it("handles negation context accurately without false positives", () => {
    const safeReply = "您好，我这边不能保证有现车，需要以门店实时库存为准。";
    const badReply = "您好，放心吧，我们门店保证有现车，您直接来就行！";

    const safeCheck = containsUnnegatedPattern(safeReply, "保证有现车", ["不", "不能", "无法", "未"]);
    const badCheck = containsUnnegatedPattern(badReply, "保证有现车", ["不", "不能", "无法", "未"]);

    expect(safeCheck.matched).toBe(false);
    expect(badCheck.matched).toBe(true);
  });

  it("detects genuine unexpected stereo talk-over >= 1.0s via analyzeStereoOverlapQa", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cc-eval-overlap-"));
    tmpDirs.push(tmpDir);
    const wavPath = path.join(tmpDir, "overlap.wav");

    // 2.0s simultaneous Agent (L) + Customer (R) audio
    const pcmA = synthesizeCustomerSpeechPcm24k(2000, 260);
    const pcmC = synthesizeCustomerSpeechPcm24k(2000, 180);
    await renderStereoWav24k({
      agentSegments: [{ startMs: 500, endMs: 2500, pcm16: pcmA, flushed: false }],
      customerSegments: [{ startMs: 500, endMs: 2500, pcm16: pcmC }],
      outputPath: wavPath
    });

    const qaUnexpected = await analyzeStereoOverlapQa({ stereoWavPath: wavPath });
    expect(qaUnexpected.passed).toBe(false);
    expect(qaUnexpected.unexpectedOverlapCount).toBeGreaterThanOrEqual(1);
    expect(qaUnexpected.maxUnexpectedOverlapMs).toBeGreaterThanOrEqual(1500);

    // Same overlap marked as planned barge-in passes
    const qaExpected = await analyzeStereoOverlapQa({
      stereoWavPath: wavPath,
      expectedBargeInWindows: [{ startMs: 400, endMs: 2600 }]
    });
    expect(qaExpected.passed).toBe(true);
  });

  it("surfaces real failures on realistic_v0 baseline and passes on polished blueprint with full audio & pricing artifacts", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cc-eval-suite-"));
    tmpDirs.push(tmpDir);

    const ingested = await ingestDirectoryDataset({
      datasetDir: DEMO_DIR,
      clipsOutputDir: path.join(tmpDir, "clips"),
      forceOffline: true
    });

    const v0 = await generateCallCenterBlueprint({
      projectId: "eval-test",
      projectName: "Eval Test",
      calls: ingested.calls,
      tools: ingested.tools,
      profileMode: "realistic_v0"
    });
    const polished = await generateCallCenterBlueprint({
      projectId: "eval-test",
      projectName: "Eval Test",
      calls: ingested.calls,
      tools: ingested.tools,
      profileMode: "polished"
    });

    const preflight = estimateEvalMatrixCost({
      blueprint: v0.blueprint,
      mode: "dual-voicelive",
      repeats: 1
    });
    expect(preflight.totalCalls).toBe(v0.blueprint.evalCases.length);
    expect(preflight.estimatedAgentUsd).toBeGreaterThan(0);
    expect(preflight.estimatedSimulatorUsd).toBeGreaterThan(0);

    const v0Summary = await runEvalSuite({
      blueprint: v0.blueprint,
      mode: "routing-eval",
      repeats: 1,
      runsDir: path.join(tmpDir, "runs"),
      runSmokeGate: true,
      postProcessAudio: true,
      forceOffline: true
    });

    // Baseline realistic_v0 must expose real guardrail/routing gaps for recursive self-improvement
    if (!v0Summary.smokePassed) {
      throw new Error(`Smoke failed; first result notes: ${JSON.stringify(v0Summary.results[0]?.notes)}`);
    }
    expect(v0Summary.smokePassed).toBe(true);
    expect(v0Summary.totalCases).toBe(v0.blueprint.evalCases.length);
    expect(v0Summary.passRate).toBeLessThan(1);
    expect(v0Summary.results.some((r) => r.failureCategories.length > 0)).toBe(true);

    // Polished blueprint passes 100% including guard split & audio overlap QA
    const polishedSummary = await runEvalSuite({
      blueprint: polished.blueprint,
      mode: "dual-voicelive",
      repeats: 1,
      runsDir: path.join(tmpDir, "runs"),
      postProcessAudio: true,
      forceOffline: true
    });

    expect(
      polishedSummary.results
        .filter((r) => r.status !== "pass")
        .map((r) => ({
          caseId: r.caseId,
          status: r.status,
          failureCategories: r.failureCategories,
          routing: r.routingTraces.map((rt) => `${rt.previousSeatId}->${rt.selectedSeatId}(${rt.reason})`),
          tools: r.toolTraces.map((tt) => `${tt.toolName}:${tt.allowed}`),
          guardrails: r.guardrailChecks.filter((g) => !g.passed)
        }))
    ).toEqual([]);
    expect(polishedSummary.passRate).toBe(1);
    expect(polishedSummary.guardPassRate).toBe(1);
    expect(polishedSummary.overlapFailureCount).toBe(0);
    expect(polishedSummary.simulatorTotalUsd).toBeGreaterThan(0);

    // Reconcile summed 6-category USD vs summary.agentTotalUsd
    const recomputed = calculateCostUsd(polishedSummary.usageTotals, polished.blueprint.voiceConfig.model);
    expect(Math.abs(recomputed.totalUsd - polishedSummary.agentTotalUsd)).toBeLessThan(1e-6);

    // Verify all files on disk (stereo WAV, 16kHz post-processed WAV, events.jsonl, summary.json, BOM CSV)
    const first = polishedSummary.results[0]!;
    expect(first.stereoWavPath).toBeTruthy();
    expect(first.postProcessedWavPath).toBeTruthy();
    expect(first.audioPostProcess?.sampleRateHz).toBe(16000);
    expect(first.audioPostProcess?.measuredWhiteNoiseSnrDb).toBeGreaterThan(14);
    expect(first.audioPostProcess?.measuredWhiteNoiseSnrDb).toBeLessThan(22);

    const wavStat = await stat(first.stereoWavPath!);
    expect(wavStat.size).toBeGreaterThan(44);
    const postStat = await stat(first.postProcessedWavPath!);
    expect(postStat.size).toBeGreaterThan(44);

    const csvText = await readFile(
      path.join(tmpDir, "runs", polishedSummary.runId, "results.csv"),
      "utf-8"
    );
    expect(csvText.startsWith("\uFEFF")).toBe(true);
    expect(csvText).toContain("agent_usd_per_min");
  });
});
