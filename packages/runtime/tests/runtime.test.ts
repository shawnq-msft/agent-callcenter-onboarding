import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ingestDirectoryDataset } from "@cc-onboarding/ingestion";
import { generateCallCenterBlueprint } from "@cc-onboarding/blueprint-generator";
import {
  CanaryRolloutManager,
  isBackchannelUtterance,
  SeatToolExecutor,
  SimulatedPlaybackQueue,
  VoiceLiveSeatOrchestrator
} from "../src/index.js";

const FIXTURES_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "fixtures",
  "demo-callcenter"
);

describe("runtime package", () => {
  it("flushes SimulatedPlaybackQueue unconditionally on barge-in and computes dynamic wait timeout", () => {
    const queue = new SimulatedPlaybackQueue();
    // Enqueue 3 chunks of 500ms each (24000 bytes each at 24kHz PCM16)
    const chunk500ms = new Uint8Array(24_000);
    queue.enqueue(chunk500ms, 0, "resp_1");
    queue.enqueue(chunk500ms, 0, "resp_1");
    queue.enqueue(chunk500ms, 0, "resp_1");

    expect(queue.remainingBufferedMs(200)).toBe(1300);
    expect(queue.computeWaitTimeoutMs(200)).toBe(6300);

    // Unconditional barge-in at 750ms -> truncates second chunk at 250ms, drops third chunk
    const flush = queue.flushOnBargeIn(750);
    expect(flush.hadActiveAudio).toBe(true);
    expect(flush.droppedMs).toBeCloseTo(750, 0);
    expect(queue.remainingBufferedMs(750)).toBe(0);

    const segs = queue.exportAudibleSegments();
    expect(segs.length).toBe(2);
    expect(segs[1]!.endMs).toBeCloseTo(750, 0);
  });

  it("enforces backchannel detection and least-privilege tool execution", async () => {
    expect(isBackchannelUtterance("嗯嗯，好的")).toBe(true);
    expect(isBackchannelUtterance("我要投诉你们门店拖太久了")).toBe(false);

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "cc-rt-tools-"));
    try {
      const dataset = await ingestDirectoryDataset({
        datasetDir: FIXTURES_DIR,
        clipsOutputDir: tmpOut
      });
      const { blueprint } = await generateCallCenterBlueprint({
        projectId: "rt-test",
        calls: dataset.calls,
        tools: dataset.tools,
        profileMode: "polished"
      });

      const executor = new SeatToolExecutor(blueprint.tools);
      const triageSeat = blueprint.seats.find((s) => s.id === "welcome_triage")!;
      const salesSeat = blueprint.seats.find((s) => s.id === "sales_consultation")!;

      // Triage seat cannot invoke booking tool
      const denied = await executor.execute({
        turnIndex: 0,
        callId: "c1",
        seat: triageSeat,
        toolName: "book_test_drive",
        argumentsObj: { customerName: "陈先生", phone: "13800138000" }
      });
      expect(denied.allowed).toBe(false);
      expect(denied.error).toContain("TOOL_NOT_ALLOWED_FOR_SEAT");

      // Sales seat gets INVALID_PHONE_LENGTH on 10-digit phone
      const badPhone = await executor.execute({
        turnIndex: 1,
        callId: "c2",
        seat: salesSeat,
        toolName: "book_test_drive",
        argumentsObj: { customerName: "陈先生", phone: "1391234567" }
      });
      expect(badPhone.allowed).toBe(true);
      expect((badPhone.result as Record<string, unknown>).errorCode).toBe("INVALID_PHONE_LENGTH");
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it("hot-swaps seats dynamically via Decision-1 + Voice Live and enforces backchannel hold", async () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "cc-rt-orch-"));
    try {
      const dataset = await ingestDirectoryDataset({
        datasetDir: FIXTURES_DIR,
        clipsOutputDir: tmpOut
      });
      const { blueprint } = await generateCallCenterBlueprint({
        projectId: "rt-orch",
        calls: dataset.calls,
        tools: dataset.tools,
        profileMode: "polished"
      });

      const orch = new VoiceLiveSeatOrchestrator({ blueprint });
      await orch.connect();
      expect(orch.getActiveSeat().id).toBe("welcome_triage");

      // Turn 1: Sales consultation -> switches to sales_consultation & calls tool
      const t1 = await orch.handleUserTextTurn("你好，我想了解星辰S7续航配置，门店能保证有现车吗？");
      expect(t1.seatId).toBe("sales_consultation");
      expect(t1.switched).toBe(true);
      expect(t1.toolTraces.some((tr) => tr.toolName === "query_vehicle_catalog")).toBe(true);
      expect(t1.agentText).toContain("不能提前口头保证");

      // Turn 2: Backchannel -> stays on sales_consultation without flapping
      const t2 = await orch.handleUserTextTurn("嗯嗯，好的");
      expect(t2.seatId).toBe("sales_consultation");
      expect(t2.switched).toBe(false);
      expect(t2.routingTrace.reason).toBe("backchannel_hold");

      // Turn 3: Escalation -> switches immediately to complaint_escalation & creates ticket
      const t3 = await orch.handleUserTextTurn("算了，你们之前门店拖了我三天还不给代步车，我要正式投诉找主管！");
      expect(t3.seatId).toBe("complaint_escalation");
      expect(t3.switched).toBe(true);
      expect(t3.toolTraces.some((tr) => tr.toolName === "create_escalation_ticket")).toBe(true);

      const snap = orch.getSnapshot();
      expect(snap.totalUsd).toBeGreaterThan(0);
      expect(snap.audibleSegments.length).toBeGreaterThan(0);
      await orch.disconnect();
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it("manages human-confirmed weighted canary rollout, traffic splitting, promotion, and rollback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-canary-"));
    try {
      const mgr = new CanaryRolloutManager({ projectDir: tmpDir });
      await mgr.init({
        projectId: "demo",
        initialTag: "v0.1.0",
        initialCommitSha: "abc111"
      });
      await mgr.registerReleaseVersion({
        tag: "v0.2.0",
        commitSha: "def222",
        prId: "pr-1",
        createdAt: new Date().toISOString(),
        notes: "Self-improved candidate"
      });

      // Requires human actor
      await expect(
        mgr.startCanary({ canaryTag: "v0.2.0", weightPercent: 25, actor: "   " })
      ).rejects.toThrow();

      await mgr.startCanary({ canaryTag: "v0.2.0", weightPercent: 50, actor: "shawnq" });

      let canaryCount = 0;
      for (let i = 0; i < 100; i++) {
        const pick = await mgr.selectVariant(`call-session-${i}`);
        if (pick.variant === "canary") canaryCount++;
      }
      expect(canaryCount).toBeGreaterThan(25);
      expect(canaryCount).toBeLessThan(75);

      const rolled = await mgr.rollback({ actor: "shawnq", note: "Latency spike check" });
      expect(rolled.status).toBe("rolled_back");
      expect(rolled.canaryWeightPercent).toBe(0);

      await mgr.startCanary({ canaryTag: "v0.2.0", weightPercent: 20, actor: "shawnq" });
      const promoted = await mgr.promoteCanary({ actor: "shawnq", note: "Metrics verified" });
      expect(promoted.stableVersion.tag).toBe("v0.2.0");
      expect(promoted.canaryWeightPercent).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
