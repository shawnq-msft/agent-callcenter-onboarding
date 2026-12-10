import { describe, expect, it } from "vitest";
import {
  BlueprintSchema,
  DEFAULTS,
  calculateCostUsd,
  calculateUsdPerMin,
  checkSeatPromptDiscipline,
  estimateMatrixCostUsd,
  extractDisjointUsage,
  runBlueprintSpoilerCheck,
  type SeatSpec
} from "../src/index.js";

describe("@cc-onboarding/shared pricing", () => {
  it("extracts 6 disjoint token meters without double-counting cached tokens", () => {
    const usage = extractDisjointUsage({
      inputTokenDetails: {
        textTokens: 10000,
        audioTokens: 5000,
        cachedTokensDetails: {
          textTokens: 4000,
          audioTokens: 1000
        }
      },
      outputTokenDetails: {
        textTokens: 2000,
        audioTokens: 3000
      }
    });

    expect(usage).toEqual({
      textInput: 6000,
      cachedTextInput: 4000,
      audioInput: 4000,
      cachedAudioInput: 1000,
      textOutput: 2000,
      audioOutput: 3000
    });

    const cost = calculateCostUsd(usage, "gpt-realtime-2.1");
    // 6k*4 + 4k*0.4 + 4k*32 + 1k*0.4 + 2k*16 + 3k*64 = 24+1.6+128+0.4+32+192 = 378 / 1000 = 0.378
    expect(cost.totalUsd).toBeCloseTo(0.378, 6);
    expect(calculateUsdPerMin(cost.totalUsd, 120_000)).toBeCloseTo(0.189, 6);
  });

  it("supports snake_case usage payloads and computes matrix spend estimates", () => {
    const usage = extractDisjointUsage({
      input_token_details: {
        text_tokens: 500,
        audio_tokens: 200,
        cached_tokens_details: { text_tokens: 100, audio_tokens: 50 }
      },
      output_token_details: {
        text_tokens: 80,
        audio_tokens: 120
      }
    });
    expect(usage.textInput).toBe(400);
    expect(usage.audioInput).toBe(150);

    const routingEst = estimateMatrixCostUsd({
      mode: "routing-eval",
      caseCount: 8,
      repeats: 1,
      model: DEFAULTS.VOICELIVE_MODEL
    });
    expect(routingEst.requiresSmokeGate).toBe(false);
    expect(routingEst.estimatedSimulatorUsd).toBe(0);

    const dualEst = estimateMatrixCostUsd({
      mode: "dual-voicelive",
      caseCount: 6,
      repeats: 3,
      model: DEFAULTS.VOICELIVE_MODEL
    });
    expect(dualEst.requiresSmokeGate).toBe(true);
    expect(dualEst.estimatedAgentUsd).toBeGreaterThan(0);
    expect(dualEst.estimatedSimulatorUsd).toBeGreaterThan(0);
  });
});

describe("@cc-onboarding/shared spoiler check & schemas", () => {
  const validSeat: SeatSpec = {
    id: "after_sales",
    name: "售后维修与保修坐席",
    description: "处理车辆保修资格核查、故障排查指引与保养预约。",
    decisionCriteria: "当客户咨询保修范围、车况故障或预约售后维保时选择本坐席。",
    promptMarkdown: [
      "## 【身份与背景】",
      "你是星辰汽车客服中心的售后专员。",
      "## 【可用工具】",
      "使用 check_warranty_eligibility 与 book_service_appointment 完成查询与预约。",
      "## 【对话准则】",
      "始终基于工具返回值核实资格，不得口头承诺未经系统确认的免费维修。",
      "## 【交接与边界】",
      "若客户转向投诉或索赔，请简要总结已收集槽位并交接至投诉升级坐席。"
    ].join("\n"),
    toolNames: ["check_warranty_eligibility"],
    slots: [],
    allowedTransitions: ["complaint_escalation"],
    escalationRules: [],
    guardrails: [],
    keywords: ["保修", "故障"]
  };

  it("passes clean unscripted 4-section prompts and defaults Voice Live config", () => {
    const bp = BlueprintSchema.parse({
      id: "demo-auto",
      name: "星辰汽车客服",
      domain: "automotive",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      defaultSeatId: "after_sales",
      seats: [validSeat],
      tools: [],
      evalCases: []
    });

    expect(bp.voiceConfig.model).toBe("gpt-realtime-2.1");
    expect(bp.voiceConfig.voiceName).toBe("zh-CN-Xiaoke:DragonHDFlashLatestNeural");
    expect(bp.routerConfig.deployment).toBe("Microsoft-Decision-1");
    expect(runBlueprintSpoilerCheck(bp).passed).toBe(true);
  });

  it("blocks scripted branches, missing sections, and leaked literals", () => {
    const leakySeat: SeatSpec = {
      ...validSeat,
      promptMarkdown: [
        "## 【身份与背景】",
        "联系人手机号 13812345678，订单 ORD-998877。",
        "如果客户说“什么时候有现车”，就回复“明天上午十点”。"
      ].join("\n")
    };

    const violations = checkSeatPromptDiscipline(leakySeat, ["沪A88888"]);
    const codes = new Set(violations.map((v) => v.code));
    expect(codes.has("MISSING_SECTION")).toBe(true);
    expect(codes.has("SCRIPTED_DIALOGUE")).toBe(true);
    expect(codes.has("LEAKED_PHONE")).toBe(true);
    expect(codes.has("LEAKED_ORDER_OR_ID")).toBe(true);
  });
});
