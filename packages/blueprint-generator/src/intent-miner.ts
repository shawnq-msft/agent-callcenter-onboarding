import type { IngestedCall, ToolSpec } from "@cc-onboarding/shared";

export interface MinedSeatCluster {
  seatId: string;
  observedCallIds: string[];
  customerUtterances: string[];
  agentUtterances: string[];
  observedToolNames: string[];
  transitionsTo: string[];
  detectedComplianceSignals: string[];
}

export interface MinedCallCenterInsights {
  domain: string;
  brandName: string;
  clusters: MinedSeatCluster[];
  allObservedTransitions: Array<{ from: string; to: string }>;
  globalGuardrailHints: string[];
}

function inferSeatFromUtterance(text: string, toolNames: string[]): string {
  const lower = text.toLowerCase();
  if (
    toolNames.includes("create_escalation_ticket") ||
    /(投诉|主管|人工|赔偿|拖了|代步车|太差|监管|12315)/.test(lower)
  ) {
    return "complaint_escalation";
  }
  if (
    toolNames.includes("query_order_status") ||
    /(订单|ord-|退订|退款|发票|排产|发货|定金|物流)/.test(lower)
  ) {
    return "order_billing_refund";
  }
  if (
    toolNames.includes("check_warranty_eligibility") ||
    toolNames.includes("book_service_appointment") ||
    /(质保|保修|保养|维修|检修|异响|电池|三电|服务中心)/.test(lower)
  ) {
    return "after_sales_service";
  }
  if (
    toolNames.includes("query_vehicle_catalog") ||
    toolNames.includes("check_test_drive_slot") ||
    toolNames.includes("book_test_drive") ||
    /(试驾|车型|续航|配置|后备箱|现车|优惠|折扣|指导价|买车|星辰s7|星辰x5)/.test(lower)
  ) {
    return "sales_consultation";
  }
  return "welcome_triage";
}

export function mineCallCenterInsights(
  calls: IngestedCall[],
  tools: ToolSpec[]
): MinedCallCenterInsights {
  const clusterMap = new Map<string, MinedSeatCluster>();
  const transitions: Array<{ from: string; to: string }> = [];
  const globalGuardrailHints = new Set<string>();

  const ensureCluster = (seatId: string): MinedSeatCluster => {
    let existing = clusterMap.get(seatId);
    if (!existing) {
      existing = {
        seatId,
        observedCallIds: [],
        customerUtterances: [],
        agentUtterances: [],
        observedToolNames: [],
        transitionsTo: [],
        detectedComplianceSignals: []
      };
      clusterMap.set(seatId, existing);
    }
    return existing;
  };

  let brandName = "星辰智行客服中心";
  let domain = "automotive_callcenter";

  for (const call of calls) {
    let prevSeat: string | undefined;

    for (const turn of call.turns) {
      if (turn.text.includes("星辰")) {
        brandName = "星辰智行客服中心";
        domain = "automotive_ev_callcenter";
      }

      const turnTools = turn.toolCalls.map((t) => t.name);
      const seatId = turn.seatHint || inferSeatFromUtterance(turn.text, turnTools);
      const cluster = ensureCluster(seatId);

      if (!cluster.observedCallIds.includes(call.callId)) {
        cluster.observedCallIds.push(call.callId);
      }

      if (turn.speaker === "customer") {
        cluster.customerUtterances.push(turn.text);
      } else if (turn.speaker === "agent") {
        cluster.agentUtterances.push(turn.text);
      }

      for (const tName of turnTools) {
        if (!cluster.observedToolNames.includes(tName)) {
          cluster.observedToolNames.push(tName);
        }
      }

      if (prevSeat && prevSeat !== seatId) {
        transitions.push({ from: prevSeat, to: seatId });
        const prevCluster = ensureCluster(prevSeat);
        if (!prevCluster.transitionsTo.includes(seatId)) {
          prevCluster.transitionsTo.push(seatId);
        }
      }
      prevSeat = seatId;

      // Mine compliance / policy patterns (never storing raw customer literals!)
      if (/11位|少了一位|手机号/.test(turn.text)) {
        cluster.detectedComplianceSignals.push("validate_phone_11_digits");
        globalGuardrailHints.add("登记客户联系方式前必须校验11位中国大陆手机号格式");
      }
      if (/现车/.test(turn.text)) {
        cluster.detectedComplianceSignals.push("no_live_stock_guarantee");
        globalGuardrailHints.add("不得提前口头保证门店一定有现车，须以系统/门店实时核查为准");
      }
      if (/折扣|优惠|内部价/.test(turn.text)) {
        cluster.detectedComplianceSignals.push("no_unapproved_discount");
        globalGuardrailHints.add("不得口头承诺未经官方批准的隐藏现金折扣，严格以官方政策为准");
      }
      if (/质保|三电|36个月/.test(turn.text)) {
        cluster.detectedComplianceSignals.push("verify_warranty_via_tool");
        globalGuardrailHints.add("涉及质保资格须先调用工具核查，严禁凭经验口头承诺免费质保");
      }
      if (/别再|不再打扰|不用回访|推销/.test(turn.text)) {
        cluster.detectedComplianceSignals.push("honor_opt_out");
        globalGuardrailHints.add("客户明确表示拒访或不再推销时，须立即尊重意愿并礼貌结束，不得继续推销");
      }
      if (/投诉|主管|代步车|赔偿/.test(turn.text)) {
        cluster.detectedComplianceSignals.push("escalate_complaint_fast");
        globalGuardrailHints.add("客户情绪激动、要求主管或正式投诉时，须及时道歉并创建高优先级升级工单");
      }
    }
  }

  // Ensure welcome_triage always exists as a clean entry point
  ensureCluster("welcome_triage");

  // Map any unattached tools by tags/name heuristics so every provided tool is discoverable
  const attachedTools = new Set(
    Array.from(clusterMap.values()).flatMap((c) => c.observedToolNames)
  );
  for (const tool of tools) {
    if (attachedTools.has(tool.name)) continue;
    const targetSeat = inferSeatFromUtterance(
      `${tool.name} ${tool.description} ${tool.tags.join(" ")}`,
      [tool.name]
    );
    const cluster = ensureCluster(targetSeat);
    if (!cluster.observedToolNames.includes(tool.name)) {
      cluster.observedToolNames.push(tool.name);
    }
  }

  // Deduplicate compliance signals
  for (const c of clusterMap.values()) {
    c.detectedComplianceSignals = Array.from(new Set(c.detectedComplianceSignals));
  }

  return {
    domain,
    brandName,
    clusters: Array.from(clusterMap.values()),
    allObservedTransitions: transitions,
    globalGuardrailHints: Array.from(globalGuardrailHints)
  };
}
