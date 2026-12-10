import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateCallCenterBlueprint } from "@cc-onboarding/blueprint-generator";
import { ingestDirectoryDataset } from "@cc-onboarding/ingestion";
import { BlueprintPRManager } from "@cc-onboarding/pr-manager";
import { runRecursiveImprovement, type ImprovementEvent } from "../src/index.js";

describe("@cc-onboarding/improver", () => {
  it("runs multi-iteration recursive self-improvement from realistic_v0 into open Git PRs without auto-merging", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "cc-improver-test-"));
    try {
      const demoDir = path.resolve(process.cwd(), "fixtures/demo-callcenter");
      const ingested = await ingestDirectoryDataset({
        datasetDir: demoDir,
        clipsOutputDir: path.join(tmpDir, "clips")
      });
      const { blueprint: v0Blueprint } = await generateCallCenterBlueprint({
        projectId: "proj-improve-e2e",
        projectName: "星辰汽车呼叫中心（v0 基线）",
        calls: ingested.calls,
        tools: ingested.tools,
        profileMode: "realistic_v0"
      });

      const prManager = new BlueprintPRManager({ rootDataDir: tmpDir });
      await prManager.initProjectRepo(v0Blueprint.id, v0Blueprint);

      const events: ImprovementEvent[] = [];
      const result = await runRecursiveImprovement({
        projectId: v0Blueprint.id,
        prManager,
        runsDir: path.join(tmpDir, "runs"),
        evalMode: "routing-eval",
        providerMode: "offline",
        maxIterations: 3,
        targetPassRate: 0.95,
        minDeltaPassRate: 0.02,
        maxBudgetUsd: 5,
        repeats: 1,
        onEvent: (ev) => events.push(ev)
      });

      // 1. Baseline realistically has failures, and recursive loop fixes them across iterations
      expect(result.baselineSummary.passRate).toBeLessThan(0.95);
      expect(result.prs.length).toBeGreaterThanOrEqual(2);
      expect(result.bestPr).toBeDefined();
      expect(result.job.stopReason).toBe("target_pass_rate_reached");

      const bestPr = result.bestPr!;
      expect(bestPr.status).toBe("open");
      expect(bestPr.spoilerCheckPassed).toBe(true);
      expect(bestPr.diffText.length).toBeGreaterThan(20);
      expect(bestPr.changedFiles.length).toBeGreaterThan(0);
      expect(bestPr.comparison).toBeDefined();
      expect(bestPr.comparison!.metrics.passRate.candidate).toBe(1);
      expect(bestPr.comparison!.metrics.passRate.delta).toBeGreaterThan(0);
      expect(bestPr.comparison!.metrics.guardPassRate.candidate).toBe(1);
      expect(bestPr.comparison!.hardGuardrailRegressed).toBe(false);
      expect(bestPr.comparison!.recommendation).toBe("approve_recommended");

      // 2. Strict human-gate invariant: `main` must remain untouched until explicit human merge
      const mainBeforeMerge = await prManager.readMainBlueprint(v0Blueprint.id);
      expect(mainBeforeMerge.version).toBe(v0Blueprint.version);
      expect(result.prs.every((p) => p.status === "open")).toBe(true);

      // 3. Emits full SSE-ready event lifecycle
      expect(events.some((e) => e.type === "baseline_evaluated")).toBe(true);
      expect(events.some((e) => e.type === "pr_created")).toBe(true);
      expect(events.some((e) => e.type === "pr_compared")).toBe(true);
      expect(events.some((e) => e.type === "job_finished")).toBe(true);

      // 4. Human confirms & merges the best PR cleanly into `main`
      const merged = await prManager.mergePR({
        projectId: v0Blueprint.id,
        prId: bestPr.prId,
        approvedBy: "shawn@contoso.com",
        note: "A/B 对比显示通过率 100%，Guard 无回退，同意合并并进入灰度"
      });
      expect(merged.pr.status).toBe("merged");
      expect(merged.releaseTag).toMatch(/^v/);

      const mainAfterMerge = await prManager.readMainBlueprint(v0Blueprint.id);
      expect(mainAfterMerge.version).not.toBe(v0Blueprint.version);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }, 30000);
});
