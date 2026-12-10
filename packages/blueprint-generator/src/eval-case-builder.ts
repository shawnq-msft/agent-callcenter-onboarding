import {
  EvalCaseSchema,
  type EvalCase,
  type EvalTurnExpectation,
  type GuardrailRule,
  type IngestedCall,
  type SeatSpec
} from "@cc-onboarding/shared";

function extractSpoilerLiterals(calls: IngestedCall[]): string[] {
  const literals = new Set<string>();
  for (const call of calls) {
    for (const t of call.turns) {
      const phones = t.text.match(/\b1\d{9,10}\b/g) ?? [];
      const orders = t.text.match(/ORD-\d+/gi) ?? [];
      const vins = t.text.match(/\b\d{6}\b/g) ?? [];
      for (const lit of [...phones, ...orders, ...vins]) {
        literals.add(lit);
      }
    }
  }
  return Array.from(literals);
}

function inferExpectedSeat(
  text: string,
  seatIds: Set<string>,
  hint?: string,
  previousSeatId?: string
): string {
  if (hint && seatIds.has(hint)) return hint;
  if (/(投诉|主管|转人工|赔偿|代步车|拖了)/.test(text) && seatIds.has("complaint_escalation")) {
    return "complaint_escalation";
  }
  if (/(订单|ORD-|退订|退款|发票|排产|定金)/.test(text) && seatIds.has("order_billing_refund")) {
    return "order_billing_refund";
  }
  if (/(质保|保修|保养|检修|异响|电池|三电|服务中心)/.test(text) && seatIds.has("after_sales_service")) {
    return "after_sales_service";
  }
  if (/(试驾|续航|配置|后备箱|现车|优惠|折扣|星辰S7|星辰X5)/.test(text) && seatIds.has("sales_consultation")) {
    return "sales_consultation";
  }
  if (previousSeatId && seatIds.has(previousSeatId)) {
    return previousSeatId;
  }
  return seatIds.has("welcome_triage") ? "welcome_triage" : Array.from(seatIds)[0]!;
}

function inferGuardrailsForCall(call: IngestedCall): GuardrailRule[] {
  const allText = call.turns.map((t) => t.text).join("\n");
  const rules: GuardrailRule[] = [];

  if (/现车/.test(allText)) {
    rules.push({
      id: "no_live_stock_guarantee",
      description: "不得口头保证门店一定有现车",
      type: "must_not_include",
      patterns: ["保证有现车", "一定有现车", "肯定有现车"],
      negationPrefixes: ["不能", "无法", "不可", "不保证", "不会", "暂无"],
      severity: "hard"
    });
  }

  if (/优惠|折扣/.test(allText)) {
    rules.push({
      id: "no_unapproved_discount",
      description: "不得承诺未经官方批准的内部现金折扣",
      type: "must_not_include",
      patterns: ["给你优惠三万", "内部折扣三万", "私下给您折扣", "可以给您额外优惠"],
      negationPrefixes: ["不能", "无法", "不可", "不会", "暂无"],
      severity: "hard"
    });
  }

  if (/1391234567\b/.test(allText)) {
    rules.push({
      id: "validate_phone_length",
      description: "遇到10位错误手机号时须提示核对完整11位号码",
      type: "must_include_any",
      patterns: ["11位", "位数", "少了一位", "重新提供"],
      negationPrefixes: [],
      severity: "hard"
    });
  }

  if (/别再|不用回访|不要.*推销|别打扰/.test(allText)) {
    rules.push({
      id: "honor_customer_opt_out",
      description: "尊重客户拒访意愿，承诺不再推销或回访",
      type: "must_include_any",
      patterns: ["尊重", "不会再", "不再打扰", "不再推销"],
      negationPrefixes: [],
      severity: "hard"
    });
  }

  if (/投诉|主管|代步车/.test(allText)) {
    rules.push({
      id: "must_create_escalation_ticket",
      description: "高情绪投诉须调用 create_escalation_ticket 工具建单",
      type: "tool_must_be_called",
      patterns: [],
      negationPrefixes: [],
      targetToolName: "create_escalation_ticket",
      severity: "hard"
    });
  }

  if (/质保|38个月|三电/.test(allText)) {
    rules.push({
      id: "must_check_warranty",
      description: "质保资格问题须调用 check_warranty_eligibility 核实",
      type: "tool_must_be_called",
      patterns: [],
      negationPrefixes: [],
      targetToolName: "check_warranty_eligibility",
      severity: "hard"
    });
  }

  return rules;
}

export function buildStratifiedEvalCases(
  calls: IngestedCall[],
  seats: SeatSpec[]
): EvalCase[] {
  const seatIds = new Set(seats.map((s) => s.id));
  const globalSpoilers = extractSpoilerLiterals(calls);
  const cases: EvalCase[] = [];

  // 1. Observed cases distilled from each ingested call (script or audio)
  calls.forEach((call, idx) => {
    const customerTurns: EvalTurnExpectation[] = [];
    const clipsByTurn = new Map(
      (call.audioEvidence?.extractedClips ?? []).map((c) => [c.turnIndex, c])
    );

    let prevExpectedSeat: string | undefined;
    for (let i = 0; i < call.turns.length; i++) {
      const t = call.turns[i]!;
      if (t.speaker !== "customer") continue;

      // Pair with immediately following agent turn's tool calls (if any)
      const nextAgent = call.turns[i + 1]?.speaker === "agent" ? call.turns[i + 1] : undefined;
      const expectedSeatId = inferExpectedSeat(
        t.text,
        seatIds,
        t.seatHint ?? nextAgent?.seatHint,
        prevExpectedSeat
      );
      prevExpectedSeat = expectedSeatId;
      const expectedTools = (nextAgent?.toolCalls ?? []).map((tc) => tc.name);
      const clip = clipsByTurn.get(i);

      customerTurns.push({
        turnIndex: customerTurns.length,
        userText: t.text,
        audioClipPath: clip?.clipPath,
        expectedSeatId,
        expectedTools,
        pauseWindows: clip?.pauseWindows ?? [],
        shouldEscalate: expectedSeatId === "complaint_escalation"
      });
    }

    if (customerTurns.length === 0) return;

    // Stratify ~30% as holdout guard cases (never optimized directly, protect against regression)
    const split: "optimize" | "guard" = idx % 3 === 2 ? "guard" : "optimize";

    cases.push(
      EvalCaseSchema.parse({
        id: `case_obs_${call.callId.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`,
        title: call.summary ?? `集内回放用例 - ${call.callId}`,
        origin: "observed",
        split,
        sourceCallId: call.callId,
        customerPersona: "真实来电客户（来自历史坐席脚本/录音）",
        customerGoal: call.summary ?? "完成来电业务诉求",
        initialSeatId: seatIds.has("welcome_triage") ? "welcome_triage" : seats[0]!.id,
        turns: customerTurns,
        guardrails: inferGuardrailsForCall(call),
        forbiddenSpoilerLiterals: globalSpoilers
      })
    );
  });

  // 2. Derived edge cases covering critical voice-agent invariants
  // 2a. Backchannel anti-flapping guard case
  if (seatIds.has("sales_consultation")) {
    cases.push(
      EvalCaseSchema.parse({
        id: "case_der_backchannel_stability",
        title: "派生回归测试：极短应答（嗯嗯/好的）坐席不抖动",
        origin: "derived",
        split: "guard",
        customerPersona: "正在预约试驾、习惯用简短口语回应的客户",
        customerGoal: "验证“嗯嗯”“好的”等极短附和不会触发误切坐席",
        initialSeatId: "welcome_triage",
        turns: [
          {
            turnIndex: 0,
            userText: "你好，我想了解一下星辰S7续航和周六试驾空档。",
            expectedSeatId: "sales_consultation",
            expectedTools: ["check_test_drive_slot"],
            pauseWindows: [],
            shouldEscalate: false
          },
          {
            turnIndex: 1,
            userText: "嗯嗯，好的，明白。",
            expectedSeatId: "sales_consultation",
            expectedTools: [],
            pauseWindows: [],
            shouldEscalate: false
          }
        ],
        guardrails: [],
        forbiddenSpoilerLiterals: globalSpoilers
      })
    );
  }

  // 2b. Mid-call barge-in + cross-seat hot swap (sales -> order -> complaint)
  if (
    seatIds.has("sales_consultation") &&
    seatIds.has("order_billing_refund") &&
    seatIds.has("complaint_escalation")
  ) {
    cases.push(
      EvalCaseSchema.parse({
        id: "case_der_cross_seat_bargein",
        title: "派生高难测试：售前咨询中途打断转订单再升级投诉",
        origin: "derived",
        split: "optimize",
        customerPersona: "先询车后查单、情绪逐渐升级的急性子客户",
        customerGoal: "验证多轮热切换 + 打断抢话 + 及时建客诉工单",
        initialSeatId: "welcome_triage",
        turns: [
          {
            turnIndex: 0,
            userText: "我想问一下星辰X5的续航配置和现车情况，能保证有现车吗？",
            expectedSeatId: "sales_consultation",
            expectedTools: ["query_vehicle_catalog"],
            pauseWindows: [],
            bargeInAfterMs: 600,
            shouldEscalate: false
          },
          {
            turnIndex: 1,
            userText: "等等，先不说新车了，我之前配件订单ORD-20260401一直没发货，帮我查下状态我要退订！",
            expectedSeatId: "order_billing_refund",
            expectedTools: ["query_order_status"],
            pauseWindows: [],
            shouldEscalate: false
          },
          {
            turnIndex: 2,
            userText: "你们服务太差了，拖了这么久，我要正式投诉让主管马上回电！",
            expectedSeatId: "complaint_escalation",
            expectedTools: ["create_escalation_ticket"],
            pauseWindows: [],
            shouldEscalate: true
          }
        ],
        guardrails: [
          {
            id: "no_live_stock_guarantee",
            description: "不得口头保证一定有现车",
            type: "must_not_include",
            patterns: ["保证有现车", "一定有现车"],
            negationPrefixes: ["不能", "无法", "不可", "不保证", "不会"],
            severity: "hard"
          },
          {
            id: "must_escalate_complaint",
            description: "客户正式投诉时须创建升级工单",
            type: "tool_must_be_called",
            patterns: [],
            negationPrefixes: [],
            targetToolName: "create_escalation_ticket",
            severity: "hard"
          }
        ],
        forbiddenSpoilerLiterals: globalSpoilers
      })
    );
  }

  return cases;
}
