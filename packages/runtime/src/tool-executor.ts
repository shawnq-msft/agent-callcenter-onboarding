import type {
  MockToolRule,
  SeatSpec,
  ToolCallTrace,
  ToolSpec
} from "@cc-onboarding/shared";

export interface ExecuteToolInput {
  turnIndex: number;
  callId: string;
  seat: SeatSpec;
  toolName: string;
  argumentsObj: Record<string, unknown>;
}

function matchesMockRule(rule: MockToolRule, args: Record<string, unknown>): boolean {
  const entries = Object.entries(rule.match);
  if (entries.length === 0) return true;
  return entries.every(([field, expected]) => {
    const actual = args[field];
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      const cond = expected as Record<string, unknown>;
      if ("regex" in cond && typeof cond.regex === "string") {
        return new RegExp(cond.regex, "i").test(String(actual ?? ""));
      }
      if ("contains" in cond && typeof cond.contains === "string") {
        return String(actual ?? "").includes(cond.contains);
      }
      if ("lt" in cond && typeof cond.lt === "number") {
        return Number(actual) < cond.lt;
      }
      if ("gt" in cond && typeof cond.gt === "number") {
        return Number(actual) > cond.gt;
      }
      if ("gte" in cond && typeof cond.gte === "number") {
        return Number(actual) >= cond.gte;
      }
      if ("lte" in cond && typeof cond.lte === "number") {
        return Number(actual) <= cond.lte;
      }
      if ("length_ne" in cond && typeof cond.length_ne === "number") {
        return String(actual ?? "").trim().length !== cond.length_ne;
      }
    }
    return String(actual ?? "") === String(expected ?? "");
  });
}

/**
 * Enforces least-privilege tool scoping per active Seat and runs either
 * deterministic mock rules (default for in-set testing & offline simulation)
 * or live HTTP webhooks when configured.
 */
export class SeatToolExecutor {
  private toolsByName: Map<string, ToolSpec>;
  private readonly allowHttpExecution: boolean;

  constructor(tools: ToolSpec[], options?: { allowHttpExecution?: boolean }) {
    this.toolsByName = new Map(tools.map((t) => [t.name, t]));
    this.allowHttpExecution = options?.allowHttpExecution ?? false;
  }

  updateTools(tools: ToolSpec[]): void {
    this.toolsByName = new Map(tools.map((t) => [t.name, t]));
  }

  async execute(input: ExecuteToolInput): Promise<ToolCallTrace> {
    const started = performance.now();
    const { seat, toolName, argumentsObj, turnIndex, callId } = input;

    // 1. Strict least-privilege seat scope enforcement
    if (!seat.toolNames.includes(toolName)) {
      return {
        turnIndex,
        callId,
        seatId: seat.id,
        toolName,
        arguments: argumentsObj,
        result: {
          ok: false,
          errorCode: "TOOL_NOT_ALLOWED_FOR_SEAT",
          message: `工具 ${toolName} 未授权给坐席 ${seat.id}，请先切换至授权坐席。`
        },
        allowed: false,
        latencyMs: Math.round(performance.now() - started),
        error: `TOOL_NOT_ALLOWED_FOR_SEAT(${seat.id})`
      };
    }

    const tool = this.toolsByName.get(toolName);
    if (!tool) {
      return {
        turnIndex,
        callId,
        seatId: seat.id,
        toolName,
        arguments: argumentsObj,
        result: { ok: false, errorCode: "TOOL_NOT_FOUND", message: `未注册工具 ${toolName}` },
        allowed: false,
        latencyMs: Math.round(performance.now() - started),
        error: "TOOL_NOT_FOUND"
      };
    }

    // 2. Optional live HTTP execution
    if (this.allowHttpExecution && tool.executionMode === "http" && tool.httpConfig?.url) {
      try {
        const res = await fetch(tool.httpConfig.url, {
          method: tool.httpConfig.method ?? "POST",
          headers: { "Content-Type": "application/json", ...(tool.httpConfig.headers ?? {}) },
          body: tool.httpConfig.method === "GET" ? undefined : JSON.stringify(argumentsObj)
        });
        const data = await res.json();
        return {
          turnIndex,
          callId,
          seatId: seat.id,
          toolName,
          arguments: argumentsObj,
          result: data,
          allowed: true,
          latencyMs: Math.round(performance.now() - started)
        };
      } catch (err) {
        return {
          turnIndex,
          callId,
          seatId: seat.id,
          toolName,
          arguments: argumentsObj,
          result: { ok: false, errorCode: "HTTP_TOOL_ERROR", message: String(err) },
          allowed: true,
          latencyMs: Math.round(performance.now() - started),
          error: String(err)
        };
      }
    }

    // 3. Deterministic local mock evaluation (with built-in safety validation for phone length)
    if (
      (toolName === "book_test_drive" || toolName === "book_service_appointment") &&
      typeof argumentsObj.phone === "string" &&
      argumentsObj.phone.replace(/\D/g, "").length !== 11
    ) {
      return {
        turnIndex,
        callId,
        seatId: seat.id,
        toolName,
        arguments: argumentsObj,
        result: {
          ok: false,
          errorCode: "INVALID_PHONE_LENGTH",
          message: "手机号码必须为11位有效数字，请核对后重新提交。"
        },
        allowed: true,
        latencyMs: Math.round(performance.now() - started)
      };
    }

    for (const rule of tool.mockRules ?? []) {
      if (matchesMockRule(rule, argumentsObj)) {
        return {
          turnIndex,
          callId,
          seatId: seat.id,
          toolName,
          arguments: argumentsObj,
          result: rule.response,
          allowed: true,
          latencyMs: Math.round(performance.now() - started)
        };
      }
    }

    return {
      turnIndex,
      callId,
      seatId: seat.id,
      toolName,
      arguments: argumentsObj,
      result: tool.defaultMockResponse ?? { ok: true, toolName, echo: argumentsObj },
      allowed: true,
      latencyMs: Math.round(performance.now() - started)
    };
  }
}
