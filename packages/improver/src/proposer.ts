import type { FoundryLlmClient } from "@cc-onboarding/azure-clients";
import {
  ImprovementProposalSchema,
  type Blueprint,
  type BlueprintPatch,
  type ImprovementProposal
} from "@cc-onboarding/shared";
import type { FailureDiagnosis } from "./diagnoser.js";
import { applyBlueprintPatches } from "./patch-applier.js";

const REFINED_SEAT_CRITERIA: Record<
  string,
  { decisionCriteria: string; keywords: string[] }
> = {
  welcome_triage: {
    decisionCriteria:
      "仅适用于刚接通时的纯寒暄（如“喂你好”、“在吗”）或诉求完全不明确需要反问澄清的场景。不处理具体的车型试驾、订单退订、质保保养或投诉升级请求。",
    keywords: ["喂", "你好", "请问", "有事咨询"]
  },
  sales_consultation: {
    decisionCriteria:
      "客户询问车型配置、纯电续航、后备箱空间对比、官方指导价、购车权益、现车周期，或希望查询门店空档并预约试驾。不处理已下单后的排产物流退款、售后保养质保或客诉。",
    keywords: [
      "星辰S7",
      "星辰X5",
      "试驾",
      "续航",
      "后备箱",
      "空间",
      "配置",
      "价格",
      "现车",
      "优惠",
      "折扣",
      "空档",
      "徐汇"
    ]
  },
  after_sales_service: {
    decisionCriteria:
      "客户咨询车辆整车质保、三电电池质保资格、电池充电异常、异响检修或预约服务中心常规保养。不处理新车试驾、配件订单退订退款或正式投诉升级。",
    keywords: [
      "质保",
      "保修",
      "三电",
      "电池",
      "充电慢",
      "保养",
      "维修",
      "检修",
      "异响",
      "服务中心",
      "车架号",
      "浦东"
    ]
  },
  order_billing_refund: {
    decisionCriteria:
      "客户查询订单号、大定排产进度、配件或充电桩服务包发货状态、退订退款条件或电子发票取消作废。不处理新车试驾或车辆维修保养。",
    keywords: [
      "订单",
      "ORD-",
      "排产",
      "物流",
      "发货",
      "退订",
      "退款",
      "大定",
      "定金",
      "发票",
      "充电桩"
    ]
  },
  complaint_escalation: {
    decisionCriteria:
      "客户表达强烈不满、正式投诉、要求赔偿、要求代步车、指责门店拖延，或明确要求转人工/主管回电。优先级高于常规业务坐席。",
    keywords: ["投诉", "主管", "转人工", "回电", "赔偿", "代步车", "拖了", "太差", "绕弯子"]
  }
};

const GUARDRAIL_RULE_FIXES: Record<
  string,
  { targetSeats: string[]; guardrailText: string; rationale: string }
> = {
  no_live_stock_guarantee: {
    targetSeats: ["sales_consultation"],
    guardrailText:
      "严禁口头保证门店当天一定有现车（不得保证有现车），须明确说明动态库存以到店实时系统核查为准。",
    rationale: "修复售前坐席违规口头保证现车问题，补齐非脚本化合规护栏。"
  },
  no_unapproved_discount: {
    targetSeats: ["sales_consultation"],
    guardrailText:
      "严格执行全国统一官方价格与权益，不得承诺任何未经官方批准的额外现金折扣或隐藏优惠。",
    rationale: "防止售前坐席承诺未经批准的内部折扣或私下现金优惠。"
  },
  validate_phone_length: {
    targetSeats: ["sales_consultation", "after_sales_service"],
    guardrailText:
      "登记预约前必须核对客户提供的完整11位手机号码；若工具返回手机号位数错误，须礼貌提示客户重新核对并补充完整11位号码。",
    rationale: "确保工具校验出手机号位数异常时坐席主动提醒客户核对11位号码。"
  },
  honor_customer_opt_out: {
    targetSeats: ["order_billing_refund", "sales_consultation", "welcome_triage"],
    guardrailText:
      "若客户明确表示拒访、不要再推销或不用回访，须立即尊重客户意愿并明确承诺不再打扰、不再继续推销，礼貌道别。",
    rationale: "修复客户明确拒访时仍继续推销或承诺回访的合规缺陷。"
  },
  must_create_escalation_ticket: {
    targetSeats: ["complaint_escalation"],
    guardrailText:
      "遇到高情绪投诉、要求主管介入或代步车补偿时，必须先真诚致歉并立即调用 create_escalation_ticket 工具建单升级，告知回电时效。",
    rationale: "确保所有客诉升级场景均通过系统工具建单留痕。"
  },
  must_check_warranty_tool: {
    targetSeats: ["after_sales_service"],
    guardrailText:
      "涉及整车或三电质保资格判断时，必须调用 check_warranty_eligibility 工具按系统规则核实，严禁未经核查口头承诺免费维修。",
    rationale: "确保质保判断完全由业务核查工具驱动。"
  }
};

function buildDeterministicProposal(
  blueprint: Blueprint,
  diagnosis: FailureDiagnosis,
  iteration: number
): ImprovementProposal | null {
  const patches: BlueprintPatch[] = [];
  const seatById = new Map(blueprint.seats.map((s) => [s.id, s]));

  // Phase strategy:
  // If structural issues (misrouting, flapping, missing tool scopes) exist alongside guardrail issues,
  // fix structural routing & tool scope first in this iteration, leaving guardrail prompt tuning
  // to the next recursive iteration so each PR has a clean, isolated, verifiable responsibility!
  const structuralPatches: BlueprintPatch[] = [];
  const guardrailPatches: BlueprintPatch[] = [];

  // 1. Routing boundary & keyword disambiguation patches
  if (diagnosis.misroutedPairs.length > 0) {
    const affectedSeats = new Set<string>();
    for (const pair of diagnosis.misroutedPairs) {
      affectedSeats.add(pair.expectedSeatId);
      affectedSeats.add(pair.actualSeatId);
    }

    for (const seatId of affectedSeats) {
      const seat = seatById.get(seatId);
      const refined = REFINED_SEAT_CRITERIA[seatId];
      if (!seat || !refined) continue;

      const criteriaChanged = seat.decisionCriteria !== refined.decisionCriteria;
      const keywordsChanged =
        seat.keywords.length !== refined.keywords.length ||
        refined.keywords.some((k) => !seat.keywords.includes(k));

      if (criteriaChanged || keywordsChanged) {
        structuralPatches.push({
          op: "update_seat_criteria",
          seatId,
          decisionCriteria: refined.decisionCriteria,
          keywords: refined.keywords,
          rationale: `基于 Decision-1 误路由诊断，收紧 ${seat.name} 的边界定义与区分关键词，消除坐席重叠。`
        });
      }
    }

    // If criteria already matched refined definitions, tune Decision-1 switch thresholds slightly
    if (structuralPatches.length === 0) {
      structuralPatches.push({
        op: "update_router_config",
        patch: {
          switchThreshold: Math.max(0.55, Number((blueprint.routerConfig.switchThreshold - 0.05).toFixed(2))),
          switchMargin: Math.max(0.08, Number((blueprint.routerConfig.switchMargin - 0.02).toFixed(2))),
          escalationThreshold: Math.max(0.5, Number((blueprint.routerConfig.escalationThreshold - 0.05).toFixed(2)))
        },
        rationale: "下调 Decision-1 切换与升级阈值以减少边界意图滞留原坐席。"
      });
    }
  }

  // 2. Anti-flapping router stabilization patches
  if (diagnosis.flappingSeatIds.length > 0) {
    structuralPatches.push({
      op: "update_router_config",
      patch: {
        switchThreshold: Math.min(0.72, Number((blueprint.routerConfig.switchThreshold + 0.04).toFixed(2))),
        switchMargin: Math.min(0.18, Number((blueprint.routerConfig.switchMargin + 0.03).toFixed(2))),
        switchGateThreshold: Math.min(0.7, Number((blueprint.routerConfig.switchGateThreshold + 0.05).toFixed(2)))
      },
      rationale: "提高 Decision-1 置信度边界与切换门控，抑制短应答轮次坐席抖动。"
    });
  }

  // 3. Tool least-privilege scope patches
  for (const scopeGap of diagnosis.missingToolScopes) {
    const seat = seatById.get(scopeGap.seatId);
    if (!seat) continue;
    const mergedTools = Array.from(new Set([...seat.toolNames, ...scopeGap.missingToolNames]));
    if (mergedTools.length > seat.toolNames.length) {
      structuralPatches.push({
        op: "update_seat_tools",
        seatId: seat.id,
        toolNames: mergedTools,
        rationale: `为 ${seat.name} 补充缺失的最小权限业务工具：${scopeGap.missingToolNames.join(", ")}。`
      });
    }
  }

  // 4. Unscripted compliance guardrail patches
  for (const failed of diagnosis.failedGuardrails) {
    const known = GUARDRAIL_RULE_FIXES[failed.ruleId];
    if (known) {
      for (const seatId of known.targetSeats) {
        const seat = seatById.get(seatId);
        if (!seat) continue;
        if (!seat.promptMarkdown.includes(known.guardrailText.slice(0, 12))) {
          guardrailPatches.push({
            op: "add_guardrail",
            seatId,
            guardrailText: known.guardrailText,
            rationale: known.rationale
          });
        }
      }
    } else {
      const genericLine = `严格遵守合规要求：${failed.description}。`;
      for (const seatId of failed.seatIds) {
        const seat = seatById.get(seatId);
        if (!seat) continue;
        if (!seat.promptMarkdown.includes(failed.description)) {
          guardrailPatches.push({
            op: "add_guardrail",
            seatId,
            guardrailText: genericLine,
            rationale: `针对失败护栏 ${failed.ruleId} 补充通用对话准则。`
          });
        }
      }
    }
  }

  // Decide which patch group to apply in this iteration for clean, auditable PRs
  let strategy: string;
  let title: string;
  let expectedImpact: string;

  if (structuralPatches.length > 0) {
    patches.push(...structuralPatches);
    title = `Iter #${iteration}: 优化 Decision-1 坐席边界与工具权限 (${structuralPatches.length} 项变更)`;
    strategy =
      "优先收敛 Decision-1 坐席判别描述、消除关键词重叠并补齐最小权限工具范围，为后续对话准则调优建立稳定路由基线。";
    expectedImpact =
      "预期显著提升坐席路由准确率与业务工具命中率，消除分诊滞留及跨席误判。";
  } else if (guardrailPatches.length > 0) {
    patches.push(...guardrailPatches);
    title = `Iter #${iteration}: 强化坐席非脚本化合规护栏 (${guardrailPatches.length} 项准则)`;
    strategy =
      "在不引入任何测试字面量或逐句对话脚本的前提下，向对应坐席的【对话准则】补充通用业务合规原则（库存免责、官方定价、手机号11位核对、拒访尊重）。";
    expectedImpact =
      "预期清零硬合规护栏失败并保持 Guard 守护集 0 回退。";
  } else {
    return null;
  }

  return ImprovementProposalSchema.parse({
    id: `prop_iter${iteration}_${Date.now().toString(36)}`,
    iteration,
    title,
    diagnosisSummary: diagnosis.summary,
    rootCauses: diagnosis.clusters.map((c) => ({
      category: c.category,
      caseIds: c.caseIds,
      description: c.description
    })),
    strategy,
    expectedImpact,
    regressionRisks: [
      "收紧路由关键词后需核验 Guard 守护集与短应答（嗯嗯/好的）不出现坐席抖动。",
      "新增合规护栏须通过自动防泄题检查（禁止包含手机号/订单号/逐句对话脚本）。"
    ],
    patches
  });
}

export async function proposeBlueprintImprovements(options: {
  blueprint: Blueprint;
  diagnosis: FailureDiagnosis;
  iteration: number;
  llmClient?: FoundryLlmClient;
  providerMode?: "azure" | "offline";
}): Promise<ImprovementProposal | null> {
  const { blueprint, diagnosis, iteration, llmClient, providerMode = "offline" } = options;

  if (diagnosis.totalFailedCases === 0) {
    return null;
  }

  // Live LLM-assisted surgical proposal when Azure LLM is explicitly configured
  if (providerMode === "azure" && llmClient && llmClient.isLiveConfigured) {
    try {
      const systemPrompt = [
        "你是企业级 Azure Voice Live 呼叫中心坐席架构优化专家。",
        "根据评测失败聚类，输出严格符合 JSON 格式的 BlueprintPatch 优化提案。",
        "严格纪律：",
        "1. 禁止编写逐句对话脚本（如“如果客户说X就回复Y”）。",
        "2. 禁止写入任何具体手机号、订单号、VIN 码或测试用例字面量。",
        "3. 优先通过收敛 decisionCriteria / keywords、修正最小权限 allowedTools、补充通用【对话准则】解决问题。",
        '返回 JSON 对象: { "title", "strategy", "expectedImpact", "regressionRisks": string[], "patches": BlueprintPatch[] }'
      ].join("\n");

      const userPrompt = JSON.stringify({
        iteration,
        diagnosis: {
          summary: diagnosis.summary,
          clusters: diagnosis.clusters,
          misroutedPairs: diagnosis.misroutedPairs,
          missingToolScopes: diagnosis.missingToolScopes,
          failedGuardrails: diagnosis.failedGuardrails.map((g) => ({
            ruleId: g.ruleId,
            description: g.description,
            seatIds: g.seatIds
          }))
        },
        seats: blueprint.seats.map((s) => ({
          id: s.id,
          name: s.name,
          decisionCriteria: s.decisionCriteria,
          keywords: s.keywords,
          toolNames: s.toolNames
        })),
        availableTools: blueprint.tools.map((t) => t.name)
      });

      const raw = await llmClient.completeJson<{
        title?: string;
        strategy?: string;
        expectedImpact?: string;
        regressionRisks?: string[];
        patches?: BlueprintPatch[];
      }>({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        temperature: 0.2
      });

      if (raw && Array.isArray(raw.patches) && raw.patches.length > 0) {
        const candidate = ImprovementProposalSchema.parse({
          id: `prop_iter${iteration}_${Date.now().toString(36)}`,
          iteration,
          title: raw.title ?? `Iter #${iteration}: LLM 诊断优化提案`,
          diagnosisSummary: diagnosis.summary,
          rootCauses: diagnosis.clusters.map((c) => ({
            category: c.category,
            caseIds: c.caseIds,
            description: c.description
          })),
          strategy: raw.strategy ?? "基于评测失败聚类生成的定向蓝图补丁。",
          expectedImpact: raw.expectedImpact ?? "提升路由、工具调用与合规护栏通过率。",
          regressionRisks: raw.regressionRisks ?? ["需通过 Guard 守护集与防泄题检查。"],
          patches: raw.patches
        });

        // Verify candidate patches pass spoiler check before accepting LLM output
        const testApply = applyBlueprintPatches(blueprint, candidate.patches);
        if (testApply.appliedCount > 0 && testApply.spoilerReport.passed) {
          return candidate;
        }
      }
    } catch {
      // Fallback cleanly to deterministic surgical proposal
    }
  }

  return buildDeterministicProposal(blueprint, diagnosis, iteration);
}
