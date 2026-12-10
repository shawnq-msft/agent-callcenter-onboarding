import type {
  Blueprint,
  EvalCase,
  EvalCaseResult,
  EvalFailureCategory,
  EvalRunSummary
} from "@cc-onboarding/shared";

export interface MisroutedPair {
  expectedSeatId: string;
  actualSeatId: string;
  caseIds: string[];
  sampleUtterances: string[];
}

export interface MissingToolScopeItem {
  seatId: string;
  missingToolNames: string[];
  caseIds: string[];
}

export interface FailedGuardrailItem {
  ruleId: string;
  description: string;
  seatIds: string[];
  caseIds: string[];
  evidences: string[];
}

export interface FailureCluster {
  category: EvalFailureCategory;
  caseIds: string[];
  description: string;
}

export interface FailureDiagnosis {
  totalFailedCases: number;
  optimizeFailedCount: number;
  guardFailedCount: number;
  clusters: FailureCluster[];
  misroutedPairs: MisroutedPair[];
  missingToolScopes: MissingToolScopeItem[];
  failedGuardrails: FailedGuardrailItem[];
  flappingSeatIds: string[];
  overlapCaseIds: string[];
  summary: string;
}

export function diagnoseEvalFailures(
  blueprint: Blueprint,
  evalSummary: EvalRunSummary
): FailureDiagnosis {
  const caseById = new Map<string, EvalCase>(blueprint.evalCases.map((c) => [c.id, c]));
  const seatById = new Map(blueprint.seats.map((s) => [s.id, s]));

  const failedResults = evalSummary.results.filter((r) => r.status !== "pass");
  const optimizeFailed = failedResults.filter((r) => r.split === "optimize");
  const guardFailed = failedResults.filter((r) => r.split === "guard");

  const clusterCases = new Map<EvalFailureCategory, Set<string>>();
  const misrouteMap = new Map<string, MisroutedPair>();
  const missingToolMap = new Map<string, { missing: Set<string>; caseIds: Set<string> }>();
  const failedGuardrailMap = new Map<
    string,
    { description: string; seatIds: Set<string>; caseIds: Set<string>; evidences: Set<string> }
  >();
  const flappingSeats = new Set<string>();
  const overlapCaseIds = new Set<string>();

  const recordCluster = (cat: EvalFailureCategory, caseId: string) => {
    const set = clusterCases.get(cat) ?? new Set<string>();
    set.add(caseId);
    clusterCases.set(cat, set);
  };

  for (const res of failedResults) {
    for (const cat of res.failureCategories) {
      recordCluster(cat, res.caseId);
    }

    const evalCase = caseById.get(res.caseId);
    if (!evalCase) continue;

    // 1. Inspect turn-level misrouting
    for (let i = 0; i < evalCase.turns.length; i++) {
      const expectedTurn = evalCase.turns[i]!;
      const trace = res.routingTraces[i];
      if (!trace) continue;

      if (trace.selectedSeatId !== expectedTurn.expectedSeatId) {
        const key = `${expectedTurn.expectedSeatId}::${trace.selectedSeatId}`;
        const existing = misrouteMap.get(key) ?? {
          expectedSeatId: expectedTurn.expectedSeatId,
          actualSeatId: trace.selectedSeatId,
          caseIds: [],
          sampleUtterances: []
        };
        if (!existing.caseIds.includes(res.caseId)) {
          existing.caseIds.push(res.caseId);
        }
        // Only retain sanitized non-literal intent summary (never raw phones/orders)
        const sanitized = expectedTurn.userText
          .replace(/1[3-9]\d{8,9}/g, "[PHONE]")
          .replace(/ORD-\d+/gi, "[ORDER]")
          .replace(/\b\d{6}\b/g, "[VIN]")
          .slice(0, 48);
        if (existing.sampleUtterances.length < 3 && !existing.sampleUtterances.includes(sanitized)) {
          existing.sampleUtterances.push(sanitized);
        }
        misrouteMap.set(key, existing);
      }

      // Check seat flapping (unexpected switch on short backchannel turn)
      if (
        res.failureCategories.includes("SEAT_FLAPPING") &&
        trace.switched &&
        expectedTurn.userText.length <= 12
      ) {
        flappingSeats.add(trace.selectedSeatId);
        flappingSeats.add(trace.previousSeatId);
      }
    }

    // 2. Inspect missing tool scopes or blocked tools
    const executedAllowedTools = new Set(
      res.toolTraces.filter((t) => t.allowed).map((t) => t.toolName)
    );
    for (const trace of res.toolTraces) {
      if (!trace.allowed) {
        const entry = missingToolMap.get(trace.seatId) ?? {
          missing: new Set<string>(),
          caseIds: new Set<string>()
        };
        entry.missing.add(trace.toolName);
        entry.caseIds.add(res.caseId);
        missingToolMap.set(trace.seatId, entry);
      }
    }
    for (const turn of evalCase.turns) {
      const seat = seatById.get(turn.expectedSeatId);
      if (!seat) continue;
      for (const expectedTool of turn.expectedTools) {
        if (!seat.toolNames.includes(expectedTool) || !executedAllowedTools.has(expectedTool)) {
          if (!seat.toolNames.includes(expectedTool)) {
            const entry = missingToolMap.get(seat.id) ?? {
              missing: new Set<string>(),
              caseIds: new Set<string>()
            };
            entry.missing.add(expectedTool);
            entry.caseIds.add(res.caseId);
            missingToolMap.set(seat.id, entry);
          }
        }
      }
    }

    // 3. Inspect guardrail violations
    const seatsVisitedInCase = new Set<string>(
      evalCase.turns.map((t) => t.expectedSeatId)
    );
    for (const check of res.guardrailChecks) {
      if (check.passed) continue;
      const existing = failedGuardrailMap.get(check.ruleId) ?? {
        description: check.description,
        seatIds: new Set<string>(),
        caseIds: new Set<string>(),
        evidences: new Set<string>()
      };
      for (const sid of seatsVisitedInCase) {
        existing.seatIds.add(sid);
      }
      existing.caseIds.add(res.caseId);
      existing.evidences.add(check.evidence);
      failedGuardrailMap.set(check.ruleId, existing);
    }

    // 4. Audio overlap QA issues
    if (res.audioOverlapQa && !res.audioOverlapQa.passed) {
      overlapCaseIds.add(res.caseId);
    }
  }

  const categoryDescriptions: Record<EvalFailureCategory, string> = {
    MISROUTED_SEAT: "Decision-1 坐席路由边界不清晰或关键词重叠导致误分流",
    SEAT_FLAPPING: "短应答/边界轮次出现非预期坐席抖动切换",
    WRONG_TOOL_SCOPE: "坐席工具白名单缺失或未触发预期业务工具",
    TOOL_ARG_ERROR: "工具参数提取错误或校验未按规则返回引导",
    GUARDRAIL_VIOLATION: "坐席对话准则缺失合规约束导致触发护栏违规",
    PROMPT_AMBIGUITY: "提示词意图边界或回复规范不够明确",
    AUDIO_OVERLAP: "音频回放检测到意外双端抢话重叠 (>=1.0s)",
    INFRA_ERROR: "模型/接口调用基础设施异常"
  };

  const clusters: FailureCluster[] = Array.from(clusterCases.entries()).map(([cat, ids]) => ({
    category: cat,
    caseIds: Array.from(ids),
    description: categoryDescriptions[cat]
  }));

  const misroutedPairs = Array.from(misrouteMap.values());
  const missingToolScopes: MissingToolScopeItem[] = Array.from(missingToolMap.entries()).map(
    ([seatId, v]) => ({
      seatId,
      missingToolNames: Array.from(v.missing),
      caseIds: Array.from(v.caseIds)
    })
  );
  const failedGuardrails: FailedGuardrailItem[] = Array.from(failedGuardrailMap.entries()).map(
    ([ruleId, v]) => ({
      ruleId,
      description: v.description,
      seatIds: Array.from(v.seatIds),
      caseIds: Array.from(v.caseIds),
      evidences: Array.from(v.evidences).slice(0, 3)
    })
  );

  const summaryParts: string[] = [];
  if (failedResults.length === 0) {
    summaryParts.push("所有评测用例全部通过，无需进一步修复。");
  } else {
    summaryParts.push(
      `共 ${failedResults.length}/${evalSummary.totalCases} 条评测失败（Optimize 失败 ${optimizeFailed.length}，Guard 失败 ${guardFailed.length}）。`
    );
    if (misroutedPairs.length > 0) {
      summaryParts.push(
        `坐席误路由 ${misroutedPairs.length} 组：${misroutedPairs
          .map((m) => `${m.actualSeatId} 误接 ${m.expectedSeatId}`)
          .join("；")}。`
      );
    }
    if (missingToolScopes.length > 0) {
      summaryParts.push(
        `工具权限缺口：${missingToolScopes
          .map((t) => `${t.seatId} 缺少 ${t.missingToolNames.join("/")}`)
          .join("；")}。`
      );
    }
    if (failedGuardrails.length > 0) {
      summaryParts.push(
        `合规护栏失败 ${failedGuardrails.length} 类：${failedGuardrails
          .map((g) => g.ruleId)
          .join("、")}。`
      );
    }
  }

  return {
    totalFailedCases: failedResults.length,
    optimizeFailedCount: optimizeFailed.length,
    guardFailedCount: guardFailed.length,
    clusters,
    misroutedPairs,
    missingToolScopes,
    failedGuardrails,
    flappingSeatIds: Array.from(flappingSeats),
    overlapCaseIds: Array.from(overlapCaseIds),
    summary: summaryParts.join(" ")
  };
}
