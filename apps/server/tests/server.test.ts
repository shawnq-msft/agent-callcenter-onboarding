import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createServerApp } from "../src/app.js";

describe("@cc-onboarding/server REST + SSE + Voice WebSocket", () => {
  let tmpDir = "";
  let baseUrl = "";
  let wsBaseUrl = "";
  let closeServer: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "cc-server-test-"));
    const demoFixturesDir = path.resolve(process.cwd(), "fixtures", "demo-callcenter");
    const { server, close } = createServerApp({
      dataDir: tmpDir,
      demoFixturesDir
    });
    closeServer = close;

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (closeServer) {
      await closeServer();
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("runs complete onboarding -> eval -> live WS voice session -> recursive PR -> human merge -> canary rollout lifecycle", async () => {
    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      status: string;
      defaults: { voiceliveModel: string; ttsVoice: string; decisionDeployment: string };
    };
    expect(health.status).toBe("ok");
    expect(health.defaults.voiceliveModel).toBe("gpt-realtime-2.1");
    expect(health.defaults.ttsVoice).toBe("zh-CN-Xiaoke:DragonHDFlashLatestNeural");
    expect(health.defaults.decisionDeployment).toBe("Microsoft-Decision-1");

    // 2. Demo onboarding
    const demoRes = await fetch(`${baseUrl}/api/projects/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileMode: "realistic_v0" })
    });
    expect(demoRes.status).toBe(201);
    const demo = (await demoRes.json()) as {
      project: { id: string; sourceSummary: { totalCalls: number; audioCalls: number } };
      blueprint: { seats: Array<{ id: string }>; evalCases: unknown[] };
      spoilerCheck: { passed: boolean };
    };
    const projectId = demo.project.id;
    expect(demo.project.sourceSummary.totalCalls).toBeGreaterThanOrEqual(7);
    expect(demo.project.sourceSummary.audioCalls).toBe(1);
    expect(demo.blueprint.seats.length).toBeGreaterThanOrEqual(5);
    expect(demo.spoilerCheck.passed).toBe(true);

    // 3. Pre-flight estimate & in-set eval + CSV/WAV streaming
    const estRes = await fetch(`${baseUrl}/api/projects/${projectId}/eval/estimate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "dual-voicelive", repeats: 1 })
    });
    expect(estRes.status).toBe(200);
    const est = (await estRes.json()) as { estimate: { totalCalls: number; estimatedAgentUsd: number } };
    expect(est.estimate.totalCalls).toBe(demo.blueprint.evalCases.length);
    expect(est.estimate.estimatedAgentUsd).toBeGreaterThan(0);

    const runRes = await fetch(`${baseUrl}/api/projects/${projectId}/eval/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "dual-voicelive",
        repeats: 1,
        forceOffline: true,
        postProcessAudio: true
      })
    });
    expect(runRes.status).toBe(201);
    const runData = (await runRes.json()) as {
      summary: {
        runId: string;
        totalCases: number;
        results: Array<{ caseId: string; repeatIndex: number; artifacts?: { stereoWav?: string } }>;
      };
    };
    expect(runData.summary.totalCases).toBe(demo.blueprint.evalCases.length);

    // Verify CSV download & stereo WAV byte-range streaming
    const csvRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/eval/runs/${runData.summary.runId}/file?path=results.csv`
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("case_id");

    const firstCase = runData.summary.results[0]!;
    const wavRel = `${firstCase.caseId}_r${firstCase.repeatIndex}/recording_stereo.wav`;
    const wavRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/eval/runs/${runData.summary.runId}/file?path=${encodeURIComponent(wavRel)}`,
      { headers: { Range: "bytes=0-43" } }
    );
    expect(wavRes.status).toBe(206);
    const wavHeader = Buffer.from(await wavRes.arrayBuffer());
    expect(wavHeader.subarray(0, 4).toString("ascii")).toBe("RIFF");

    // 4. WebSocket live voice simulator (Decision-1 routing + hot-swap + tool + audio + barge-in)
    const ws = new WebSocket(`${wsBaseUrl}/ws/voice-session?projectId=${projectId}&forceOffline=true`);
    const wsEvents: Array<{ type: string; [k: string]: unknown }> = [];

    await new Promise<void>((resolve, reject) => {
      ws.on("error", reject);
      ws.on("message", (data) => {
        const msg = JSON.parse(data.toString("utf8")) as { type: string; [k: string]: unknown };
        wsEvents.push(msg);
        if (msg.type === "session_meta") {
          ws.send(JSON.stringify({ type: "user_text", text: "你好，我想查一下星辰S7续航并预约周六上午10点试驾" }));
        } else if (msg.type === "turn_completed") {
          ws.send(JSON.stringify({ type: "barge_in" }));
        } else if (msg.type === "barge_in_ack") {
          ws.close();
          resolve();
        }
      });
    });

    expect(wsEvents.some((e) => e.type === "session_meta")).toBe(true);
    expect(wsEvents.some((e) => e.type === "decision_evaluated")).toBe(true);
    expect(wsEvents.some((e) => e.type === "seat_switched")).toBe(true);
    expect(wsEvents.some((e) => e.type === "tool_executed")).toBe(true);
    expect(wsEvents.some((e) => e.type === "agent_audio_delta")).toBe(true);
    expect(wsEvents.some((e) => e.type === "telemetry")).toBe(true);

    // 5. Recursive self-improvement job -> PR diff + A/B report -> human-confirmed merge -> Canary rollout
    const impStartRes = await fetch(`${baseUrl}/api/projects/${projectId}/improve/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxIterations: 3, targetPassRate: 0.95, repeats: 1, forceOffline: true })
    });
    expect(impStartRes.status).toBe(202);
    const { job } = (await impStartRes.json()) as { job: { jobId: string } };

    // Poll until job completes
    let finalJobStatus = "running";
    let createdPrIds: string[] = [];
    let bestPrIdFromJob: string | undefined;
    for (let i = 0; i < 60; i++) {
      const pollRes = await fetch(`${baseUrl}/api/projects/${projectId}/improve/jobs/${job.jobId}`);
      const polled = (await pollRes.json()) as {
        job: {
          status: string;
          iterations: Array<{ prId: string }>;
          bestPrId?: string;
        };
      };
      finalJobStatus = polled.job.status;
      createdPrIds = polled.job.iterations.map((it) => it.prId);
      bestPrIdFromJob = polled.job.bestPrId;
      if (finalJobStatus !== "running") {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    expect(finalJobStatus).toBe("completed");
    expect(createdPrIds.length).toBeGreaterThanOrEqual(2);

    const bestPrId = bestPrIdFromJob ?? createdPrIds[createdPrIds.length - 1]!;
    const prDetailRes = await fetch(`${baseUrl}/api/projects/${projectId}/prs/${bestPrId}`);
    expect(prDetailRes.status).toBe(200);
    const prDetail = (await prDetailRes.json()) as {
      pr: {
        status: string;
        diffText: string;
        comparison?: { metrics: { passRate: { delta: number } }; recommendation: string };
      };
      comparisonMarkdown: string;
    };
    expect(prDetail.pr.status).toBe("open"); // NEVER auto-merged
    expect(prDetail.pr.diffText.length).toBeGreaterThan(20);
    expect(prDetail.pr.comparison?.metrics.passRate.delta).toBeGreaterThan(0);
    expect(prDetail.comparisonMarkdown).toContain("PR 效果对比报告");

    // Merging without approvedBy MUST fail
    const badMergeRes = await fetch(`${baseUrl}/api/projects/${projectId}/prs/${bestPrId}/merge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvedBy: "" })
    });
    expect(badMergeRes.status).toBe(400);

    // Human-confirmed merge registers immutable release tag (still 0% canary!)
    const mergeRes = await fetch(`${baseUrl}/api/projects/${projectId}/prs/${bestPrId}/merge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvedBy: "Shawn", note: "A/B 达标，批准合并准备灰度" })
    });
    expect(mergeRes.status).toBe(200);
    const merged = (await mergeRes.json()) as {
      releaseTag: string;
      canary: { status: string; canaryWeightPercent: number; versions: Array<{ tag: string }> };
    };
    expect(merged.canary.status).toBe("stable_only");
    expect(merged.canary.canaryWeightPercent).toBe(0);
    expect(merged.canary.versions.some((v) => v.tag === merged.releaseTag)).toBe(true);

    // Human-confirmed Canary 10% -> 50% -> 100% Promote -> Export config
    const startCanaryRes = await fetch(`${baseUrl}/api/projects/${projectId}/canary/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ canaryTag: merged.releaseTag, weightPercent: 10, actor: "Shawn" })
    });
    expect(startCanaryRes.status).toBe(200);
    const c1 = (await startCanaryRes.json()) as { canary: { canaryWeightPercent: number; status: string } };
    expect(c1.canary.status).toBe("canary_active");
    expect(c1.canary.canaryWeightPercent).toBe(10);

    const w50Res = await fetch(`${baseUrl}/api/projects/${projectId}/canary/weight`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ weightPercent: 50, actor: "Shawn" })
    });
    expect(w50Res.status).toBe(200);

    const promoteRes = await fetch(`${baseUrl}/api/projects/${projectId}/canary/promote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor: "Shawn", note: "灰度指标正常，全量切换" })
    });
    expect(promoteRes.status).toBe(200);
    const promoted = (await promoteRes.json()) as {
      canary: { stableVersion: { tag: string }; status: string };
    };
    expect(promoted.canary.stableVersion.tag).toBe(merged.releaseTag);
    expect(promoted.canary.status).toBe("stable_only");

    const exportRes = await fetch(`${baseUrl}/api/projects/${projectId}/canary/export`);
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as {
      deploymentConfig: { azureVoiceLive: { model: string }; decisionRouter: { deployment: string } };
    };
    expect(exported.deploymentConfig.azureVoiceLive.model).toBe("gpt-realtime-2.1");
    expect(exported.deploymentConfig.decisionRouter.deployment).toBe("Microsoft-Decision-1");
  }, 60_000);
});
