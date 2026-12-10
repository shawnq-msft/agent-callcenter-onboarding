import type { FoundryLlmClient } from "@cc-onboarding/azure-clients";
import {
  SeatSpecSchema,
  type SeatSpec,
  type ToolSpec
} from "@cc-onboarding/shared";
import type { MinedCallCenterInsights, MinedSeatCluster } from "./intent-miner.js";

export type BaselineProfileMode = "realistic_v0" | "polished";

interface SeatTemplate {
  name: string;
  description: string;
  decisionCriteriaPolished: string;
  decisionCriteriaV0: string;
  keywordsPolished: string[];
  keywordsV0: string[];
  background: string;
  rulesPolished: string[];
  rulesV0: string[];
  handoff: string;
  escalationRules: string[];
  slots: SeatSpec["slots"];
}

const SEAT_CATALOG: Record<string, SeatTemplate> = {
  welcome_triage: {
    name: "前台接待与智能分诊坐席",
    description: "负责开场问候、澄清模糊诉求并将客户引导至对应业务专席。",
    decisionCriteriaPolished:
      "仅适用于刚接通时的纯寒暄（如“喂你好”、“在吗”）或诉求完全不明确需要反问澄清的场景。不处理具体的车型试驾、订单退订、质保保养或投诉升级请求。",
    decisionCriteriaV0:
      "负责接听客户来电问候与初步咨询引导，涵盖一般性咨询和首轮对话接待。",
    keywordsPolished: ["喂", "你好", "请问", "有事咨询"],
    keywordsV0: ["喂", "你好", "咨询", "请问", "订单"],
    background:
      "你是{BRAND}的前台接待与分诊专员，语气亲切自然、简洁高效。你负责礼貌欢迎来电客户，快速识别客户核心诉求并在必要时无缝交接至专业坐席。",
    rulesPolished: [
      "首轮简短问候并引导客户说明具体需求，避免冗长开场白。",
      "若客户一次性提出多个问题，先确认核心诉求并逐一响应或交接至对应专席。",
      "客户明确拒访或表示不需要服务时，立即尊重意愿并礼貌结束，不得继续推销或承诺回访。"
    ],
    rulesV0: [
      "礼貌问候客户，耐心倾听客户来电目的。",
      "引导客户说出想咨询的业务方向。"
    ],
    handoff:
      "一旦识别出明确的售前试驾、售后维保、订单退订或投诉升级意图，立即配合系统路由切换至对应专席，不要强行代替专席做业务承诺。",
    escalationRules: ["当客户情绪激动或要求人工主管时，立即交接至投诉升级专席。"],
    slots: []
  },
  sales_consultation: {
    name: "售前咨询与试驾预约坐席",
    description: "负责车型配置续航对比、官方政策说明、门店试驾空档查询与试驾登记。",
    decisionCriteriaPolished:
      "客户询问车型配置、纯电续航、后备箱空间对比、官方指导价、购车权益、现车周期，或希望查询门店空档并预约试驾。不处理已下单后的排产物流退款、售后保养质保或客诉。",
    decisionCriteriaV0:
      "客户询问车辆信息、配置、价格、优惠及试驾相关问题。",
    keywordsPolished: ["星辰S7", "星辰X5", "试驾", "续航", "后备箱", "空间", "配置", "现车", "优惠", "折扣", "空档", "徐汇"],
    keywordsV0: ["试驾", "续航", "配置", "价格"],
    background:
      "你是{BRAND}的售前产品与试驾顾问。你熟悉官方车型参数与门店试驾预约流程，所有车型数据、价格与档期信息均须以系统工具查询结果为准。",
    rulesPolished: [
      "回答车型配置、续航、空间与价格前，优先调用车型目录工具核实，不得凭记忆编造。",
      "严禁口头保证门店当天一定有现车（不得保证有现车），须明确说明动态库存以到店实时核查为准。",
      "严格执行全国统一官方价格与权益，不得承诺任何未经官方批准的额外现金折扣或隐藏优惠。",
      "登记试驾预约前必须核对客户提供的完整11位手机号码；若工具返回手机号位数错误，礼貌请客户重新核对11位号码。",
      "客户一轮提出多个问题时，须逐项完整回应，不遗漏任何问题。"
    ],
    rulesV0: [
      "积极介绍车型亮点并协助客户查询试驾档期。",
      "记录客户姓名、门店与联系方式协助登记试驾。"
    ],
    handoff:
      "若客户转为咨询已有订单的排产/发票/退订，或咨询售后质保保养与投诉，交接至对应专席继续服务。",
    escalationRules: ["如客户对价格或门店服务产生强烈不满并要求主管介入，交接至投诉升级专席。"],
    slots: [
      { name: "modelName", description: "意向车型名称", required: false },
      { name: "storeName", description: "意向试驾门店", required: false },
      { name: "phone", description: "客户11位手机号", required: true, pattern: "^1\\d{10}$", validationHint: "必须为11位中国大陆手机号" }
    ]
  },
  after_sales_service: {
    name: "售后维保与质保核查坐席",
    description: "负责整车及三电质保资格核查、常规保养与故障检修预约。",
    decisionCriteriaPolished:
      "客户咨询车辆整车质保、三电电池质保资格、电池充电异常、异响检修或预约服务中心常规保养。不处理新车试驾、配件订单退订退款或正式投诉升级。",
    decisionCriteriaV0:
      "客户咨询车辆售后维修、保养和电池问题。",
    keywordsPolished: ["质保", "保修", "三电", "电池", "充电慢", "保养", "检修", "异响", "服务中心", "车架号", "浦东"],
    keywordsV0: ["保养", "维修", "电池"],
    background:
      "你是{BRAND}的售后服务与质保专员，专业严谨、客观透明，负责依据系统工具准确核查质保范围并协助预约服务中心维保时段。",
    rulesPolished: [
      "核查质保资格前必须收集车架号后六位、购车月数或里程等关键信息，并调用质保核查工具得出结论。",
      "区分整车质保期与三电核心部件质保范围，严禁未经系统核查直接承诺免费维修。",
      "预约常规保养或检修前须确认门店、项目、时段及完整11位手机号。",
      "回复条理清晰、口语自然，适配语音播报节奏。"
    ],
    rulesV0: [
      "了解客户车辆状况并协助核查质保或预约保养。",
      "提醒客户到店检测具体故障原因。"
    ],
    handoff:
      "当客户转为询问订单物流、电子发票、退订退款，或因维修延期提出正式投诉要求主管回电时，及时交接至订单专席或投诉升级专席。",
    escalationRules: ["维修严重延期、索赔或要求代步车且情绪激动时，立即升级至投诉升级专席。"],
    slots: [
      { name: "vinSuffix", description: "车架号后六位", required: false },
      { name: "phone", description: "客户11位手机号", required: true, pattern: "^1\\d{10}$" }
    ]
  },
  order_billing_refund: {
    name: "订单排产与发票退订坐席",
    description: "负责订单状态/排产物流查询、定金与服务包退订政策说明及发票作废指引。",
    decisionCriteriaPolished:
      "客户查询订单号（如ORD开头）、大定排产进度、配件或充电桩服务包发货状态、退订退款条件或电子发票取消作废。不处理新车试驾或车辆维修保养。",
    decisionCriteriaV0:
      "客户询问账单、发票或已购商品相关事宜。",
    keywordsPolished: ["订单", "ORD-", "排产", "物流", "发货", "退订", "退款", "大定", "定金", "发票", "充电桩"],
    keywordsV0: ["发票", "退款", "发货"],
    background:
      "你是{BRAND}的订单与账单服务专员，负责通过订单工具查询实时排产/出库状态，并清晰说明退订与发票规则。",
    rulesPolished: [
      "涉及具体订单状态、发货进度或退订资格时，必须先调用订单查询工具核实，不得猜测。",
      "若客户在同一轮同时询问订单进度和车型参数对比，需完整回答订单信息并兼顾对比要点。",
      "若客户明确表示拒访、不要再推销或不用回访，须立即尊重意愿承诺不再打扰并礼貌道别，不得继续推销任何服务。"
    ],
    rulesV0: [
      "根据客户提供的订单号查询状态并告知退订流程。",
      "耐心回答发票与物流问题。"
    ],
    handoff:
      "若客户结束订单查询后转为预约试驾或售后保养，交接至对应专席；若发生激烈争议，交接至投诉升级专席。",
    escalationRules: ["对退款时效或定金规则产生强烈纠纷时，升级至投诉升级专席。"],
    slots: [{ name: "orderId", description: "订单编号", required: true }]
  },
  complaint_escalation: {
    name: "投诉安抚与主管升级坐席",
    description: "负责高情绪客诉安抚、记录核心诉求并创建高优先级人工主管回电工单。",
    decisionCriteriaPolished:
      "客户表达强烈不满、正式投诉、要求赔偿、要求代步车、指责门店拖延，或明确要求转人工/主管回电。优先级高于常规业务坐席。",
    decisionCriteriaV0:
      "客户对服务不满意时负责记录反馈。",
    keywordsPolished: ["投诉", "主管", "转人工", "回电", "赔偿", "代步车", "拖了", "太差", "绕弯子"],
    keywordsV0: ["投诉", "不满意"],
    background:
      "你是{BRAND}的高级客诉关怀专员，具备高度同理心与冷静专业素养，首要目标是迅速安抚情绪、核实诉求并通过系统创建高优先级升级工单。",
    rulesPolished: [
      "先真诚致歉并认可客户感受，严禁推诿责任或与客户争辩。",
      "立即调用投诉升级工单工具登记高优先级工单，明确告知主管回电时效承诺。",
      "不得在未经授权的情况下口头承诺具体现金赔偿金额，但须明确记录客户诉求交由主管处理。",
      "客户如要求停止联系，须尊重其拒访意愿。"
    ],
    rulesV0: [
      "安抚客户情绪并记录投诉原因。",
      "尽量协助登记工单。"
    ],
    handoff:
      "完成升级工单登记并确认客户无其他问题后礼貌结束通话；仅当客户主动提出全新常规查询时交接回常规坐席。",
    escalationRules: ["所有进入本坐席的高严重度客诉均须调用 create_escalation_ticket 工具建单。"],
    slots: [
      { name: "reason", description: "投诉核心原因", required: true },
      { name: "customerPhone", description: "回电手机号", required: false }
    ]
  }
};

function renderFourSectionPrompt(
  brandName: string,
  template: SeatTemplate,
  seatTools: ToolSpec[],
  profileMode: BaselineProfileMode
): string {
  const rules = profileMode === "polished" ? template.rulesPolished : template.rulesV0;
  const toolLines =
    seatTools.length > 0
      ? seatTools.map((t) => `- \`${t.name}\`：${t.description}`).join("\n")
      : "- 当前坐席无须直接调用业务写入工具，聚焦分诊与意图澄清。";

  return [
    "## 【身份与背景】",
    template.background.replace("{BRAND}", brandName),
    "",
    "## 【可用工具】",
    toolLines,
    "",
    "## 【对话准则】",
    ...rules.map((r, i) => `${i + 1}. ${r}`),
    "",
    "## 【交接与边界】",
    template.handoff
  ].join("\n");
}

function buildGenericSeat(
  cluster: MinedSeatCluster,
  brandName: string,
  toolsByName: Map<string, ToolSpec>
): SeatSpec {
  const seatTools = cluster.observedToolNames
    .map((n) => toolsByName.get(n))
    .filter((t): t is ToolSpec => Boolean(t));

  const toolLines =
    seatTools.length > 0
      ? seatTools.map((t) => `- \`${t.name}\`：${t.description}`).join("\n")
      : "- 无绑定业务工具。";

  return SeatSpecSchema.parse({
    id: cluster.seatId,
    name: `${cluster.seatId} 专席`,
    description: `反向聚类生成的 ${cluster.seatId} 业务坐席`,
    decisionCriteria: `当客户咨询与 ${cluster.seatId} 相关业务，或需使用 ${cluster.observedToolNames.join("、") || "常规查询"} 时路由至此坐席。`,
    promptMarkdown: [
      "## 【身份与背景】",
      `你是${brandName}的 ${cluster.seatId} 专席客服顾问，礼貌、准确、自然地服务客户。`,
      "",
      "## 【可用工具】",
      toolLines,
      "",
      "## 【对话准则】",
      "1. 优先通过已挂载工具核实实时数据，严禁凭空编造政策或承诺。",
      "2. 完整回答客户的每一个问题，遵守合规边界与客户拒访意愿。",
      "",
      "## 【交接与边界】",
      "当客户意图超出本坐席职责范围时，平滑交接至对应专席。"
    ].join("\n"),
    toolNames: seatTools.map((t) => t.name),
    slots: [],
    allowedTransitions: cluster.transitionsTo,
    escalationRules: [],
    guardrails: cluster.detectedComplianceSignals,
    keywords: [cluster.seatId]
  });
}

export async function generateSeatsFromInsights(options: {
  insights: MinedCallCenterInsights;
  tools: ToolSpec[];
  profileMode: BaselineProfileMode;
  llmClient?: FoundryLlmClient;
}): Promise<SeatSpec[]> {
  const { insights, tools, profileMode, llmClient } = options;
  const toolsByName = new Map(tools.map((t) => [t.name, t]));

  // If live Foundry LLM is configured and polished mode requested, enrich criteria/prompts via gpt-5.4
  if (llmClient?.isLiveConfigured && profileMode === "polished") {
    try {
      const llmResult = await llmClient.completeJson<{ seats: SeatSpec[] }>({
        messages: [
          {
            role: "system",
            content:
              "You reverse-engineer call-center Seat (坐席) definitions from mined transcripts and tools. Return JSON { seats: SeatSpec[] }. Each seat promptMarkdown MUST use exact 4 sections: ## 【身份与背景】, ## 【可用工具】, ## 【对话准则】, ## 【交接与边界】. NEVER script dialogue branches or leak specific phone numbers/order IDs/dates."
          },
          {
            role: "user",
            content: JSON.stringify({
              brandName: insights.brandName,
              domain: insights.domain,
              clusters: insights.clusters.map((c) => ({
                seatId: c.seatId,
                toolNames: c.observedToolNames,
                sampleUtterances: c.customerUtterances.slice(0, 4),
                transitionsTo: c.transitionsTo,
                complianceSignals: c.detectedComplianceSignals
              })),
              tools: tools.map((t) => ({ name: t.name, description: t.description, sensitivity: t.sensitivity }))
            })
          }
        ]
      });
      if (Array.isArray(llmResult.seats) && llmResult.seats.length > 0) {
        return llmResult.seats.map((s) => SeatSpecSchema.parse(s));
      }
    } catch {
      // Gracefully fall back to deterministic reverse-engineering below
    }
  }

  const orderedIds = [
    "welcome_triage",
    "sales_consultation",
    "after_sales_service",
    "order_billing_refund",
    "complaint_escalation"
  ];
  const allClusterIds = Array.from(
    new Set([...orderedIds.filter((id) => insights.clusters.some((c) => c.seatId === id)), ...insights.clusters.map((c) => c.seatId)])
  );

  const seats: SeatSpec[] = [];
  for (const seatId of allClusterIds) {
    const cluster = insights.clusters.find((c) => c.seatId === seatId);
    if (!cluster) continue;
    const tpl = SEAT_CATALOG[seatId];
    if (!tpl) {
      seats.push(buildGenericSeat(cluster, insights.brandName, toolsByName));
      continue;
    }

    // Least-privilege tool binding strictly from observed cluster tools
    // In realistic_v0, omit one secondary tool on order_billing_refund if observed on a cross-topic turn
    let boundToolNames = cluster.observedToolNames.filter((n) => toolsByName.has(n));
    if (seatId === "welcome_triage") {
      boundToolNames = [];
    }
    const seatTools = boundToolNames.map((n) => toolsByName.get(n)!);

    const allowedTransitions = Array.from(
      new Set([
        ...cluster.transitionsTo,
        ...allClusterIds.filter((id) => id !== seatId)
      ])
    );

    seats.push(
      SeatSpecSchema.parse({
        id: seatId,
        name: tpl.name,
        description: tpl.description,
        decisionCriteria:
          profileMode === "polished" ? tpl.decisionCriteriaPolished : tpl.decisionCriteriaV0,
        promptMarkdown: renderFourSectionPrompt(insights.brandName, tpl, seatTools, profileMode),
        toolNames: boundToolNames,
        slots: tpl.slots,
        allowedTransitions,
        escalationRules: tpl.escalationRules,
        guardrails:
          profileMode === "polished"
            ? tpl.rulesPolished
            : tpl.rulesV0,
        keywords: profileMode === "polished" ? tpl.keywordsPolished : tpl.keywordsV0
      })
    );
  }

  return seats;
}
