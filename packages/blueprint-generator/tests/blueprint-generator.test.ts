import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ingestDirectoryDataset } from "@cc-onboarding/ingestion";
import { DEFAULTS, runBlueprintSpoilerCheck } from "@cc-onboarding/shared";
import { generateCallCenterBlueprint } from "../src/index.js";

const FIXTURES_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "fixtures",
  "demo-callcenter"
);

describe("blueprint-generator", () => {
  it("reverse-engineers 5 seats, 4-section unscripted prompts, least-privilege tools, and stratified eval cases", async () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "cc-bp-gen-"));
    try {
      const dataset = await ingestDirectoryDataset({
        datasetDir: FIXTURES_DIR,
        clipsOutputDir: tmpOut
      });

      const bundle = await generateCallCenterBlueprint({
        projectId: "demo-ev-cc",
        calls: dataset.calls,
        tools: dataset.tools,
        profileMode: "realistic_v0"
      });

      const bp = bundle.blueprint;
      expect(bp.voiceConfig.model).toBe(DEFAULTS.VOICELIVE_MODEL);
      expect(bp.voiceConfig.voiceName).toBe(DEFAULTS.VOICELIVE_VOICE_NAME);
      expect(bp.routerConfig.deployment).toBe(DEFAULTS.DECISION_DEPLOYMENT);
      expect(bp.seats.length).toBe(5);

      const seatIds = bp.seats.map((s) => s.id);
      expect(seatIds).toContain("welcome_triage");
      expect(seatIds).toContain("sales_consultation");
      expect(seatIds).toContain("after_sales_service");
      expect(seatIds).toContain("order_billing_refund");
      expect(seatIds).toContain("complaint_escalation");

      // Least-privilege tools: welcome_triage has 0 tools, sales has sales tools only
      const triage = bp.seats.find((s) => s.id === "welcome_triage")!;
      const sales = bp.seats.find((s) => s.id === "sales_consultation")!;
      const complaint = bp.seats.find((s) => s.id === "complaint_escalation")!;
      expect(triage.toolNames).toEqual([]);
      expect(sales.toolNames).toContain("query_vehicle_catalog");
      expect(sales.toolNames).not.toContain("create_escalation_ticket");
      expect(complaint.toolNames).toContain("create_escalation_ticket");

      // 4-section unscripted prompt structure + zero spoilers
      for (const seat of bp.seats) {
        expect(seat.promptMarkdown).toContain("【身份与背景】");
        expect(seat.promptMarkdown).toContain("【可用工具】");
        expect(seat.promptMarkdown).toContain("【对话准则】");
        expect(seat.promptMarkdown).toContain("【交接与边界】");
      }
      expect(bundle.spoilerCheck.passed).toBe(true);
      expect(runBlueprintSpoilerCheck(bp).passed).toBe(true);

      // Stratified optimize + guard eval cases
      const optimizeCases = bp.evalCases.filter((c) => c.split === "optimize");
      const guardCases = bp.evalCases.filter((c) => c.split === "guard");
      expect(optimizeCases.length).toBeGreaterThanOrEqual(4);
      expect(guardCases.length).toBeGreaterThanOrEqual(2);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});
