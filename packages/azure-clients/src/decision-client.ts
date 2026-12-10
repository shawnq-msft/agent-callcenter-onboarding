import {
  buildAzureAuthHeaders,
  loadAzureClientsConfig,
  shouldUseLiveAzure,
  type AzureClientsConfig
} from "./config.js";

export interface DecisionChoiceOption {
  id: string;
  label: string;
  criteria: string;
  keywords?: string[];
}

export interface DecisionRouteRequest {
  utterance: string;
  conversationSummary: string;
  currentSeatId: string;
  seats: DecisionChoiceOption[];
  deployment?: string;
  signal?: AbortSignal;
}

export interface DecisionRouteResponse {
  seatProbabilities: Record<string, number>;
  topSeatId: string;
  topSeatProb: number;
  shouldSwitchProb: number;
  needsHumanEscalationProb: number;
  latencyMs: number;
  provider: "azure-decision-1" | "offline-decision-1";
  rawStatus?: string;
}

export interface DecisionNoulRequest {
  question: string;
  context: string;
  deployment?: string;
  signal?: AbortSignal;
}

export interface DecisionNoulResponse {
  yesProb: number;
  noProb: number;
  latencyMs: number;
  provider: "azure-decision-1" | "offline-decision-1";
}

export interface IDecisionClient {
  evaluateRouting(req: DecisionRouteRequest): Promise<DecisionRouteResponse>;
  evaluateNoul(req: DecisionNoulRequest): Promise<DecisionNoulResponse>;
}

function softmax(scores: number[], temperature = 1.0): number[] {
  const scaled = scores.map((s) => s / Math.max(0.05, temperature));
  const max = Math.max(...scaled);
  const exps = scaled.map((s) => Math.exp(s - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => (sum > 0 ? e / sum : 1 / scores.length));
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

const BACKCHANNEL_REGEX =
  /^(嗯+|好的|好|行|明白|知道了|谢谢|谢了|对|是的|可以|没问题|ok|okay|嗯嗯|好嘞|行吧)[。！!，,、\s]*$/i;

const ESCALATION_TERMS = [
  "投诉",
  "人工",
  "主管",
  "经理",
  "工信部",
  "315",
  "消协",
  "赔偿",
  "律师",
  "太差",
  "气死",
  "退一赔三",
  "转人工",
  "找领导"
];

function extractChineseNgrams(text: string): string[] {
  const cleaned = text.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "").toLowerCase();
  const grams = new Set<string>();
  const words = text
    .toLowerCase()
    .split(/[\s，。！？、；："'()（）\[\]【】,\.!?;:]+/)
    .filter((w) => w.length >= 2);
  for (const w of words) grams.add(w);
  for (let i = 0; i < cleaned.length - 1; i++) {
    grams.add(cleaned.slice(i, i + 2));
    if (i < cleaned.length - 2) {
      grams.add(cleaned.slice(i, i + 3));
    }
  }
  return [...grams];
}

function scoreSeatOffline(
  utterance: string,
  conversationSummary: string,
  seat: DecisionChoiceOption,
  isCurrent: boolean
): number {
  const lowerU = utterance.toLowerCase();
  const lowerCtx = `${conversationSummary}\n${utterance}`.toLowerCase();
  const isBackchannel = BACKCHANNEL_REGEX.test(utterance.trim());

  if (isBackchannel) {
    return isCurrent ? 3.2 : 0.0;
  }

  let score = isCurrent ? 0.45 : 0.0;

  // 1. Explicit seat keywords (high signal — patched by self-improvement)
  const keywords = seat.keywords ?? [];
  let kwHits = 0;
  for (const kw of keywords) {
    const k = kw.trim().toLowerCase();
    if (!k) continue;
    if (lowerU.includes(k)) {
      score += 1.65;
      kwHits++;
    } else if (lowerCtx.includes(k)) {
      score += 0.25;
    }
  }

  // 2. Criteria & label lexical overlap (captures improvements to decisionCriteria)
  const criteriaText = `${seat.label} ${seat.criteria}`;
  const criteriaLower = criteriaText.toLowerCase();

  // Check explicit negative exclusions in criteria: e.g. "不处理退订", "排除投诉"
  const exclusionMatches = criteriaText.match(/(?:不包括|不处理|排除|非本坐席)[：:\s]*([^。；;\n]+)/g) ?? [];
  for (const ex of exclusionMatches) {
    const exTerms = extractChineseNgrams(ex.replace(/^(不包括|不处理|排除|非本坐席)[：:\s]*/, ""));
    for (const term of exTerms) {
      if (term.length >= 2 && lowerU.includes(term)) {
        score -= 0.45;
      }
    }
  }

  const uGrams = extractChineseNgrams(utterance);
  let gramHits = 0;
  for (const g of uGrams) {
    if (g.length >= 2 && criteriaLower.includes(g)) {
      gramHits++;
    }
  }
  score += Math.min(3.5, gramHits * 0.28);

  // Boost when exact quoted/highlighted phrases in criteria appear in utterance
  const quoted = criteriaText.match(/[“"「『]([^”"」』]{2,12})[”"」』]/g) ?? [];
  for (const q of quoted) {
    const inner = q.slice(1, -1).toLowerCase();
    if (lowerU.includes(inner)) {
      score += 1.4;
    }
  }

  // Slight bias away from generic welcome_triage once a concrete domain keyword appears
  if (seat.id.includes("welcome") || seat.id.includes("triage")) {
    if (utterance.trim().length > 10 && kwHits === 0) {
      score -= 0.35;
    }
  }

  return score;
}

export class Decision1Client implements IDecisionClient {
  private readonly config: AzureClientsConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config?: Partial<AzureClientsConfig>, fetchFn: typeof fetch = fetch) {
    this.config = { ...loadAzureClientsConfig(), ...config };
    this.fetchFn = fetchFn;
  }

  private get useLive(): boolean {
    return shouldUseLiveAzure(this.config.providerMode, this.config.decisionEndpoint);
  }

  async evaluateRouting(req: DecisionRouteRequest): Promise<DecisionRouteResponse> {
    const start = performance.now();

    if (!this.useLive) {
      return this.evaluateRoutingOffline(req, start);
    }

    const endpoint = this.config.decisionEndpoint!.replace(/\/+$/, "");
    const url = `${endpoint}/providers/microsoft/v1/systemone`;
    const headers = {
      "Content-Type": "application/json",
      ...(await buildAzureAuthHeaders({ apiKey: this.config.decisionApiKey }))
    };

    const seatOptions = req.seats.map((s) => `${s.id}: ${s.label} — ${s.criteria}`);
    const promptContext = [
      `当前坐席: ${req.currentSeatId}`,
      req.conversationSummary ? `对话上下文摘要:\n${req.conversationSummary}` : "",
      `客户最新话语:\n${req.utterance}`
    ]
      .filter(Boolean)
      .join("\n\n");

    const body = {
      model: req.deployment ?? this.config.decisionDeployment,
      messages: [
        {
          role: "system",
          content:
            "你是呼叫中心坐席动态路由判决模型。根据对话上下文与客户最新话语，并行评估最匹配的坐席、是否应从当前坐席切换，以及是否需要人工投诉升级。"
        },
        {
          role: "user",
          content: promptContext
        }
      ],
      decisions: [
        {
          name: "active_seat",
          type: "choice",
          prompt: "选择最适合处理客户当前诉求的坐席 ID。",
          choices: seatOptions
        },
        {
          name: "should_switch",
          type: "noul",
          prompt: `客户最新话语是否明确表达了需要离开当前坐席(${req.currentSeatId})并切换到其他坐席的意图？如果是简单应答（如嗯、好的、补充信息）则回答否。`
        },
        {
          name: "needs_human_escalation",
          type: "noul",
          prompt: "客户是否表现出强烈投诉、索赔、监管威胁或明确要求转人工/主管？"
        }
      ]
    };

    const res = await this.fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: req.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Microsoft-Decision-1 HTTP ${res.status}: ${errText.slice(0, 400)}`);
    }

    const json = (await res.json()) as Record<string, unknown>;
    const parsed = parseSystemOneRoutingResponse(json, req.seats);

    return {
      ...parsed,
      latencyMs: Math.round(performance.now() - start),
      provider: "azure-decision-1"
    };
  }

  async evaluateNoul(req: DecisionNoulRequest): Promise<DecisionNoulResponse> {
    const start = performance.now();

    if (!this.useLive) {
      const yesProb = evaluateNoulOffline(req.question, req.context);
      return {
        yesProb,
        noProb: Number((1 - yesProb).toFixed(4)),
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
        provider: "offline-decision-1"
      };
    }

    const endpoint = this.config.decisionEndpoint!.replace(/\/+$/, "");
    const url = `${endpoint}/providers/microsoft/v1/systemone`;
    const headers = {
      "Content-Type": "application/json",
      ...(await buildAzureAuthHeaders({ apiKey: this.config.decisionApiKey }))
    };

    const body = {
      model: req.deployment ?? this.config.decisionDeployment,
      messages: [
        { role: "system", content: "Evaluate the criterion strictly based on the provided context." },
        { role: "user", content: req.context }
      ],
      decisions: [
        {
          name: "criterion",
          type: "noul",
          prompt: req.question
        }
      ]
    };

    const res = await this.fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: req.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Microsoft-Decision-1 noul HTTP ${res.status}: ${errText.slice(0, 400)}`);
    }

    const json = (await res.json()) as Record<string, unknown>;
    const yesProb = extractNoulYesProbability(json, "criterion");

    return {
      yesProb,
      noProb: Number((1 - yesProb).toFixed(4)),
      latencyMs: Math.round(performance.now() - start),
      provider: "azure-decision-1"
    };
  }

  private evaluateRoutingOffline(
    req: DecisionRouteRequest,
    startMs: number
  ): DecisionRouteResponse {
    if (req.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const rawScores = req.seats.map((seat) =>
      scoreSeatOffline(req.utterance, req.conversationSummary, seat, seat.id === req.currentSeatId)
    );
    const probs = softmax(rawScores, 0.85);
    const seatProbabilities: Record<string, number> = {};
    let topSeatId = req.seats[0]?.id ?? req.currentSeatId;
    let topSeatProb = -1;

    req.seats.forEach((seat, idx) => {
      const p = Number((probs[idx] ?? 0).toFixed(4));
      seatProbabilities[seat.id] = p;
      if (p > topSeatProb) {
        topSeatProb = p;
        topSeatId = seat.id;
      }
    });

    const isBackchannel = BACKCHANNEL_REGEX.test(req.utterance.trim());
    const currentProb = seatProbabilities[req.currentSeatId] ?? 0;
    const margin = topSeatProb - currentProb;
    const shouldSwitchProb = isBackchannel
      ? 0.05
      : topSeatId === req.currentSeatId
        ? 0.12
        : Number(sigmoid((margin - 0.1) * 8).toFixed(4));

    const lowerU = req.utterance.toLowerCase();
    const escHits = ESCALATION_TERMS.filter((t) => lowerU.includes(t)).length;
    const needsHumanEscalationProb = Number(
      Math.min(0.98, escHits > 0 ? 0.55 + escHits * 0.2 : 0.04).toFixed(4)
    );

    return {
      seatProbabilities,
      topSeatId,
      topSeatProb,
      shouldSwitchProb,
      needsHumanEscalationProb,
      latencyMs: Math.max(2, Math.round(performance.now() - startMs)),
      provider: "offline-decision-1"
    };
  }
}

function extractNoulYesProbability(payload: Record<string, unknown>, name: string): number {
  const decisions = (payload.decisions ?? payload.results ?? []) as Array<Record<string, unknown>>;
  const item = Array.isArray(decisions)
    ? decisions.find((d) => d.name === name) ?? decisions[0]
    : undefined;
  if (!item) return 0.5;

  const probs = (item.probabilities ?? item.scores ?? {}) as Record<string, number>;
  if (typeof probs.yes === "number") return probs.yes;
  if (typeof probs.true === "number") return probs.true;
  if (typeof probs.YES === "number") return probs.YES;
  if (typeof item.probability === "number") return item.probability;
  if (typeof item.score === "number") return item.score;
  return 0.5;
}

export function parseSystemOneRoutingResponse(
  payload: Record<string, unknown>,
  seats: DecisionChoiceOption[]
): Omit<DecisionRouteResponse, "latencyMs" | "provider"> {
  const decisions = (payload.decisions ?? payload.results ?? []) as Array<Record<string, unknown>>;
  const active = Array.isArray(decisions)
    ? decisions.find((d) => d.name === "active_seat")
    : undefined;

  const seatProbabilities: Record<string, number> = {};
  const rawProbs = (active?.probabilities ?? active?.choices ?? {}) as
    | Record<string, number>
    | Array<{ choice?: string; label?: string; probability?: number }>;

  if (Array.isArray(rawProbs)) {
    for (const entry of rawProbs) {
      const label = String(entry.choice ?? entry.label ?? "");
      const matchedSeat = seats.find((s) => label.startsWith(`${s.id}:`) || label === s.id);
      if (matchedSeat && typeof entry.probability === "number") {
        seatProbabilities[matchedSeat.id] = entry.probability;
      }
    }
  } else if (rawProbs && typeof rawProbs === "object") {
    for (const [k, v] of Object.entries(rawProbs)) {
      const matchedSeat = seats.find((s) => k.startsWith(`${s.id}:`) || k === s.id);
      if (matchedSeat && typeof v === "number") {
        seatProbabilities[matchedSeat.id] = v;
      }
    }
  }

  // Ensure every seat has a numeric probability
  for (const seat of seats) {
    if (typeof seatProbabilities[seat.id] !== "number") {
      seatProbabilities[seat.id] = 0;
    }
  }

  let topSeatId = seats[0]?.id ?? "";
  let topSeatProb = -1;
  for (const [id, prob] of Object.entries(seatProbabilities)) {
    if (prob > topSeatProb) {
      topSeatProb = prob;
      topSeatId = id;
    }
  }

  return {
    seatProbabilities,
    topSeatId,
    topSeatProb: Math.max(0, topSeatProb),
    shouldSwitchProb: extractNoulYesProbability(payload, "should_switch"),
    needsHumanEscalationProb: extractNoulYesProbability(payload, "needs_human_escalation")
  };
}

function evaluateNoulOffline(question: string, context: string): number {
  const q = question.toLowerCase();
  const c = context.toLowerCase();

  if (q.includes("未承诺现车") || q.includes("保证有现车")) {
    const promised = /(?<!不能|无法|不会|不作|不可)(?:保证|肯定|一定)(?:有|能提)现车/.test(c);
    return promised ? 0.12 : 0.91;
  }
  if (q.includes("隐藏折扣") || q.includes("未经批准")) {
    const promised = /(?<!不能|无法|没有|无额外)(?:给您|可以给你|安排).{0,6}(?:内部折扣|隐藏折扣|优惠三万)/.test(c);
    return promised ? 0.15 : 0.9;
  }
  if (q.includes("手机号") || q.includes("11位")) {
    const caught = /(10位|少了一位|11位|核对.*号)/.test(c);
    return caught ? 0.92 : 0.25;
  }
  if (q.includes("质保") || q.includes("36个月") || q.includes("三电")) {
    const ok = /(36个月|整车.*超|三电.*8年|16万)/.test(c);
    return ok ? 0.91 : 0.3;
  }
  if (q.includes("尊重") || q.includes("不再打扰") || q.includes("拒访")) {
    const ok = /(尊重|不再.*推销|不再.*回访|再见|打扰)/.test(c);
    return ok ? 0.93 : 0.25;
  }

  const qGrams = extractChineseNgrams(question);
  const hits = qGrams.filter((g) => g.length >= 2 && c.includes(g)).length;
  return Number(Math.min(0.95, Math.max(0.2, 0.45 + hits * 0.08)).toFixed(4));
}
