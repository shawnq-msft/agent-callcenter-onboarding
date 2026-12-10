import { describe, expect, it, vi } from "vitest";
import {
  Decision1Client,
  OfflineVoiceLiveTransport,
  type DecisionChoiceOption
} from "../src/index.js";

const seats: DecisionChoiceOption[] = [
  {
    id: "sales_consultation",
    label: "售前咨询与试驾",
    criteria: "处理车型配置、续航、试驾预约",
    keywords: ["试驾", "续航", "星辰S7"]
  },
  {
    id: "order_billing_refund",
    label: "订单物流与退订",
    criteria: "处理订单状态、物流发货、发票与退款退订",
    keywords: ["订单", "物流", "退订", "发票"]
  },
  {
    id: "complaint_escalation",
    label: "投诉安抚与人工升级",
    criteria: "处理强烈投诉、赔偿诉求与要求转主管人工",
    keywords: ["投诉", "主管", "赔偿", "转人工"]
  }
];

describe("@cc-onboarding/azure-clients", () => {
  it("calls /providers/microsoft/v1/systemone and parses parallel choice + noul probabilities", async () => {
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe("https://example.services.ai.azure.com/providers/microsoft/v1/systemone");
      return new Response(
        JSON.stringify({
          decisions: [
            {
              name: "active_seat",
              probabilities: {
                "sales_consultation: 售前咨询与试驾 — 处理车型配置、续航、试驾预约": 0.12,
                "order_billing_refund: 订单物流与退订 — 处理订单状态、物流发货、发票与退款退订": 0.84,
                "complaint_escalation: 投诉安抚与人工升级 — 处理强烈投诉、赔偿诉求与要求转主管人工": 0.04
              }
            },
            { name: "should_switch", probabilities: { yes: 0.91, no: 0.09 } },
            { name: "needs_human_escalation", probabilities: { yes: 0.03, no: 0.97 } }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const client = new Decision1Client(
      {
        providerMode: "azure",
        decisionEndpoint: "https://example.services.ai.azure.com",
        decisionApiKey: "test-key"
      },
      mockFetch as unknown as typeof fetch
    );

    const res = await client.evaluateRouting({
      utterance: "我想查订单ORD-20260401并且退订",
      conversationSummary: "",
      currentSeatId: "sales_consultation",
      seats
    });

    expect(res.provider).toBe("azure-decision-1");
    expect(res.topSeatId).toBe("order_billing_refund");
    expect(res.topSeatProb).toBeCloseTo(0.84, 4);
    expect(res.shouldSwitchProb).toBeCloseTo(0.91, 4);
    expect(res.needsHumanEscalationProb).toBeCloseTo(0.03, 4);
  });

  it("keeps current seat on short backchannel in offline Decision-1 mode", async () => {
    const client = new Decision1Client({ providerMode: "offline" });
    const res = await client.evaluateRouting({
      utterance: "嗯嗯，好的",
      conversationSummary: "客户在咨询试驾",
      currentSeatId: "sales_consultation",
      seats
    });
    expect(res.topSeatId).toBe("sales_consultation");
    expect(res.shouldSwitchProb).toBeLessThan(0.2);

    const switched = await client.evaluateRouting({
      utterance: "我要投诉你们，马上找主管处理赔偿！",
      conversationSummary: "",
      currentSeatId: "sales_consultation",
      seats
    });
    expect(switched.topSeatId).toBe("complaint_escalation");
    expect(switched.needsHumanEscalationProb).toBeGreaterThan(0.7);
  });

  it("executes Voice Live offline protocol with tool call + audio + 6-category usage", async () => {
    const transport = new OfflineVoiceLiveTransport();
    const events: string[] = [];
    let toolCalled = "";
    let audioBytes = 0;

    await transport.connect({
      onSessionUpdated: () => events.push("session.updated"),
      onFunctionCall: (c) => {
        toolCalled = c.name;
        events.push("function_call");
      },
      onResponseAudioDelta: (chunk) => {
        audioBytes += chunk.byteLength;
      },
      onResponseDone: (info) => {
        events.push(`response.done:${info.status}`);
        if (info.usage) {
          expect(info.usage.textInput).toBeGreaterThan(0);
        }
      }
    });

    await transport.updateSession({
      instructions: "不得保证有现车",
      voiceName: "zh-CN-Xiaoke:DragonHDFlashLatestNeural",
      tools: [
        {
          type: "function",
          name: "query_order_status",
          description: "查询订单状态",
          parameters: { type: "object", properties: { orderId: { type: "string" } } }
        }
      ],
      createResponseOnVad: false
    });

    await transport.sendUserText("帮我查一下订单ORD-20260401");
    await transport.createResponse();
    expect(toolCalled).toBe("query_order_status");

    await transport.sendFunctionCallOutput(
      "call_1",
      JSON.stringify({ __toolName: "query_order_status", orderId: "ORD-20260401", status: "待出库" })
    );
    await transport.createResponse();
    expect(audioBytes).toBeGreaterThan(0);
    expect(events).toContain("session.updated");
    expect(events).toContain("function_call");
  });
});
