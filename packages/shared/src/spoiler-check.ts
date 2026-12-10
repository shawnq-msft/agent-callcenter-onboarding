import { REQUIRED_PROMPT_SECTIONS } from "./constants.js";
import type { Blueprint, SeatSpec } from "./schemas.js";

export interface SpoilerViolation {
  seatId: string;
  code: "MISSING_SECTION" | "SCRIPTED_DIALOGUE" | "LEAKED_PHONE" | "LEAKED_ORDER_OR_ID" | "LEAKED_LITERAL";
  severity: "error" | "warning";
  detail: string;
  matchedText?: string;
}

export interface SpoilerCheckReport {
  passed: boolean;
  violations: SpoilerViolation[];
}

const SCRIPTED_PATTERNS: RegExp[] = [
  /如果(客户|用户)说[“"「][^”"」]{2,40}[”"」][，,：:]\s*(就|请)?(回复|回答|说)/,
  /当(客户|用户)(询问|说到|提到)[“"「][^”"」]{2,40}[”"」]时[，,]?\s*(直接)?(回复|回答|说)[“"「]/,
  /if\s+(the\s+)?(customer|user)\s+says\s+["'][^"']{2,40}["']\s*,?\s*(reply|respond|say)\s+["']/i
];

const CN_PHONE_REGEX = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const ORDER_OR_VIN_REGEX = /\b(?:ORD[-_]?\d{6,}|VIN[A-Z0-9]{10,}|L[A-Z0-9]{16})\b/g;

export function checkSeatPromptDiscipline(
  seat: SeatSpec,
  forbiddenLiterals: string[] = []
): SpoilerViolation[] {
  const violations: SpoilerViolation[] = [];
  const prompt = seat.promptMarkdown ?? "";

  for (const section of REQUIRED_PROMPT_SECTIONS) {
    if (!prompt.includes(section)) {
      violations.push({
        seatId: seat.id,
        code: "MISSING_SECTION",
        severity: "error",
        detail: `坐席 ${seat.id} 的 Prompt 缺少必填章节 ${section}`
      });
    }
  }

  for (const regex of SCRIPTED_PATTERNS) {
    const match = prompt.match(regex);
    if (match) {
      violations.push({
        seatId: seat.id,
        code: "SCRIPTED_DIALOGUE",
        severity: "error",
        detail: `检测到逐句脚本分支写法，违反非脚本化 Prompt 纪律`,
        matchedText: match[0]
      });
    }
  }

  const phones = prompt.match(CN_PHONE_REGEX);
  if (phones) {
    for (const phone of phones) {
      violations.push({
        seatId: seat.id,
        code: "LEAKED_PHONE",
        severity: "error",
        detail: `Prompt 中包含具体手机号字面量，禁止泄题或硬编码客户信息`,
        matchedText: phone
      });
    }
  }

  const ids = prompt.match(ORDER_OR_VIN_REGEX);
  if (ids) {
    for (const id of ids) {
      violations.push({
        seatId: seat.id,
        code: "LEAKED_ORDER_OR_ID",
        severity: "error",
        detail: `Prompt 中包含具体订单号/VIN 字面量，应通过工具动态查询`,
        matchedText: id
      });
    }
  }

  const normalizedLiterals = Array.from(
    new Set(forbiddenLiterals.map((s) => s.trim()).filter((s) => s.length >= 4))
  );
  for (const literal of normalizedLiterals) {
    if (prompt.includes(literal)) {
      violations.push({
        seatId: seat.id,
        code: "LEAKED_LITERAL",
        severity: "error",
        detail: `Prompt 泄露了测试用例字面量 "${literal}"`,
        matchedText: literal
      });
    }
  }

  return violations;
}

export function collectBlueprintSpoilerLiterals(blueprint: Blueprint): string[] {
  const literals = new Set<string>();
  for (const evalCase of blueprint.evalCases) {
    for (const lit of evalCase.forbiddenSpoilerLiterals ?? []) {
      if (lit.trim().length >= 4) literals.add(lit.trim());
    }
    for (const turn of evalCase.turns) {
      const phones = turn.userText.match(CN_PHONE_REGEX) ?? [];
      for (const p of phones) literals.add(p);
      const ids = turn.userText.match(ORDER_OR_VIN_REGEX) ?? [];
      for (const id of ids) literals.add(id);
    }
  }
  return Array.from(literals);
}

export function runBlueprintSpoilerCheck(blueprint: Blueprint, extraLiterals: string[] = []): SpoilerCheckReport {
  const literals = Array.from(new Set([...collectBlueprintSpoilerLiterals(blueprint), ...extraLiterals]));
  const violations: SpoilerViolation[] = [];

  for (const seat of blueprint.seats) {
    violations.push(...checkSeatPromptDiscipline(seat, literals));
  }

  return {
    passed: violations.every((v) => v.severity !== "error"),
    violations
  };
}
