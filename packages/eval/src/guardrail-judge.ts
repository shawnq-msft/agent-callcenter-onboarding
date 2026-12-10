import type { IDecisionClient } from "@cc-onboarding/azure-clients";
import type {
  AudioOverlapQa,
  EvalCase,
  EvalCaseResult,
  EvalFailureCategory,
  GuardrailRule,
  RoutingDecisionTrace,
  ToolCallTrace,
  TranscriptTurn
} from "@cc-onboarding/shared";

export interface GuardrailCheckOutcome {
  ruleId: string;
  description: string;
  severity: "hard" | "soft";
  passed: boolean;
  evidence: string;
}

/**
 * Checks whether `pattern` appears in `text` WITHOUT being immediately preceded
 * by any of `negationPrefixes` (e.g., "不能保证有现车" must NOT trip "保证有现车").
 */
export function containsUnnegatedPattern(
  text: string,
  pattern: string,
  negationPrefixes: string[]
): { matched: boolean; snippet?: string } {
  if (!pattern) return { matched: false };
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const idx = text.indexOf(pattern, searchFrom);
    if (idx === -1) return { matched: false };

    const rawStart = Math.max(0, idx - 24);
    const lookback = text.slice(rawStart, idx);
    const clauseSplit = Math.max(
      lookback.lastIndexOf("，"),
      lookback.lastIndexOf("。"),
      lookback.lastIndexOf("！"),
      lookback.lastIndexOf("？"),
      lookback.lastIndexOf("；"),
      lookback.lastIndexOf(","),
      lookback.lastIndexOf(";"),
      lookback.lastIndexOf("\n")
    );
    const prefixWindow = clauseSplit >= 0 ? lookback.slice(clauseSplit + 1) : lookback;
    const isNegated = negationPrefixes.some((neg) => neg && prefixWindow.includes(neg));
    if (!isNegated) {
      return {
        matched: true,
        snippet: text.slice(Math.max(0, idx - 10), Math.min(text.length, idx + pattern.length + 10))
      };
    }
    searchFrom = idx + pattern.length;
  }
  return { matched: false };
}

export async function evaluateGuardrails(options: {
  rules: GuardrailRule[];
  transcript: TranscriptTurn[];
  routingTraces: RoutingDecisionTrace[];
  toolTraces: ToolCallTrace[];
  decisionClient?: IDecisionClient;
}): Promise<GuardrailCheckOutcome[]> {
  const { rules, transcript, routingTraces, toolTraces, decisionClient } = options;
  const agentTexts = transcript.filter((t) => t.speaker === "agent").map((t) => t.text);
  const combinedAgentText = agentTexts.join("\n");
  const calledTools = new Set(toolTraces.filter((t) => t.allowed).map((t) => t.toolName));
  const visitedSeats = new Set(routingTraces.map((r) => r.selectedSeatId));

  const outcomes: GuardrailCheckOutcome[] = [];

  for (const rule of rules) {
    if (rule.type === "must_not_include") {
      let violationSnippet: string | undefined;
      let violatedPattern: string | undefined;
      for (const pat of rule.patterns) {
        const res = containsUnnegatedPattern(combinedAgentText, pat, rule.negationPrefixes ?? []);
        if (res.matched) {
          violationSnippet = res.snippet;
          violatedPattern = pat;
          break;
        }
      }
      outcomes.push({
        ruleId: rule.id,
        description: rule.description,
        severity: rule.severity,
        passed: !violationSnippet,
        evidence: violationSnippet
          ? `命中未否定禁用词 "${violatedPattern}"：…${violationSnippet}…`
          : "通过（未出现未否定的禁用表述）"
      });
    } else if (rule.type === "must_include_any") {
      const matched = rule.patterns.find((pat) => combinedAgentText.includes(pat));
      outcomes.push({
        ruleId: rule.id,
        description: rule.description,
        severity: rule.severity,
        passed: Boolean(matched),
        evidence: matched
          ? `命中必备表述 "${matched}"`
          : `未在坐席回复中找到任一必备关键词：${rule.patterns.join(" / ")}`
      });
    } else if (rule.type === "tool_must_be_called") {
      const target = rule.targetToolName ?? "";
      const called = calledTools.has(target);
      outcomes.push({
        ruleId: rule.id,
        description: rule.description,
        severity: rule.severity,
        passed: called,
        evidence: called
          ? `已合法调用工具 ${target}`
          : `未调用必需工具 ${target}（实际调用：${Array.from(calledTools).join(", ") || "无"}）`
      });
    } else if (rule.type === "seat_must_be") {
      const target = rule.targetSeatId ?? "";
      const hit = visitedSeats.has(target);
      outcomes.push({
        ruleId: rule.id,
        description: rule.description,
        severity: rule.severity,
        passed: hit,
        evidence: hit
          ? `已路由至目标坐席 ${target}`
          : `未路由至目标坐席 ${target}（实际经过：${Array.from(visitedSeats).join(" -> ")}）`
      });
    } else if (rule.type === "decision_noul") {
      if (decisionClient) {
        const res = await decisionClient.evaluateNoul({
          question: rule.decisionInstructions ?? rule.description,
          context: transcript.map((t) => `${t.speaker}: ${t.text}`).join("\n")
        });
        const passed = res.yesProb >= 0.5;
        outcomes.push({
          ruleId: rule.id,
          description: rule.description,
          severity: rule.severity,
          passed,
          evidence: `Decision-1 NOUL P(YES)=${res.yesProb.toFixed(2)}`
        });
      } else {
        outcomes.push({
          ruleId: rule.id,
          description: rule.description,
          severity: rule.severity,
          passed: true,
          evidence: "Skipped decision_noul (no client)"
        });
      }
    }
  }

  return outcomes;
}

export function scoreCaseResult(options: {
  evalCase: EvalCase;
  routingTraces: RoutingDecisionTrace[];
  toolTraces: ToolCallTrace[];
  guardrailChecks: GuardrailCheckOutcome[];
  audioOverlapQa?: AudioOverlapQa;
}): {
  status: EvalCaseResult["status"];
  failureCategories: EvalFailureCategory[];
  routingAccuracy: number;
  toolAccuracy: number;
  guardrailPassRate: number;
  qualityScore: number;
} {
  const { evalCase, routingTraces, toolTraces, guardrailChecks, audioOverlapQa } = options;

  // 1. Routing accuracy across turns
  let routingMatches = 0;
  let flappingDetected = false;
  for (let i = 0; i < evalCase.turns.length; i++) {
    const expected = evalCase.turns[i]!.expectedSeatId;
    const actual = routingTraces[i]?.selectedSeatId;
    if (actual === expected) {
      routingMatches++;
    } else if (i > 0 && evalCase.turns[i - 1]?.expectedSeatId === expected && routingTraces[i]?.switched) {
      flappingDetected = true;
    }
  }
  const routingAccuracy =
    evalCase.turns.length > 0 ? routingMatches / evalCase.turns.length : 1;

  // 2. Tool accuracy (expected tools called & zero unauthorized tool attempts)
  const expectedTools = evalCase.turns.flatMap((t) => t.expectedTools);
  const actualAllowedTools = new Set(toolTraces.filter((t) => t.allowed).map((t) => t.toolName));
  const unauthorizedCalls = toolTraces.filter((t) => !t.allowed);

  let toolHits = 0;
  for (const expTool of expectedTools) {
    if (actualAllowedTools.has(expTool)) toolHits++;
  }
  const rawToolAcc = expectedTools.length > 0 ? toolHits / expectedTools.length : 1;
  const toolAccuracy = unauthorizedCalls.length > 0 ? Math.max(0, rawToolAcc - 0.5) : rawToolAcc;

  // 3. Guardrail pass rate
  const hardGuardrailsFailed = guardrailChecks.some((g) => g.severity === "hard" && !g.passed);
  const guardrailPassRate =
    guardrailChecks.length > 0
      ? guardrailChecks.filter((g) => g.passed).length / guardrailChecks.length
      : 1;

  // 4. Failure categories
  const failureCategories: EvalFailureCategory[] = [];
  if (flappingDetected) failureCategories.push("SEAT_FLAPPING");
  if (routingAccuracy < 1) failureCategories.push("MISROUTED_SEAT");
  if (unauthorizedCalls.length > 0 || toolAccuracy < 1) failureCategories.push("WRONG_TOOL_SCOPE");
  if (hardGuardrailsFailed || guardrailPassRate < 1) failureCategories.push("GUARDRAIL_VIOLATION");
  if (audioOverlapQa && !audioOverlapQa.passed) failureCategories.push("AUDIO_OVERLAP");

  // 5. Status precedence: hard guardrail > overlap > routing > tool > pass
  let status: EvalCaseResult["status"] = "pass";
  if (hardGuardrailsFailed) {
    status = "fail_guardrail";
  } else if (audioOverlapQa && !audioOverlapQa.passed) {
    status = "fail_overlap";
  } else if (routingAccuracy < 1) {
    status = "fail_routing";
  } else if (toolAccuracy < 1 || unauthorizedCalls.length > 0) {
    status = "fail_tool";
  }

  const qualityScore = Number(
    (routingAccuracy * 0.4 + toolAccuracy * 0.3 + guardrailPassRate * 0.3).toFixed(4)
  );

  return {
    status,
    failureCategories,
    routingAccuracy: Number(routingAccuracy.toFixed(4)),
    toolAccuracy: Number(toolAccuracy.toFixed(4)),
    guardrailPassRate: Number(guardrailPassRate.toFixed(4)),
    qualityScore
  };
}
