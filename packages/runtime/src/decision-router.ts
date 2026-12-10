import type { DecisionChoiceOption, IDecisionClient } from "@cc-onboarding/azure-clients";
import type {
  Blueprint,
  RoutingDecisionTrace,
  SeatSpec
} from "@cc-onboarding/shared";

const BACKCHANNEL_REGEX =
  /^(嗯+|恩+|哦+|喔+|啊+|好|好的|行|行吧|可以|明白|知道了|收到|对|对的|是的|ok|okay|yes|yeah|uh-huh)$/i;

export function isBackchannelUtterance(text: string): boolean {
  const cleaned = text.replace(/[\s，。！？、,.!?;；：:～~]+/g, "").trim();
  if (!cleaned) return true;
  if (BACKCHANNEL_REGEX.test(cleaned)) return true;
  // Short multi-token pure acknowledgments like "嗯嗯好的明白"
  const withoutFillers = cleaned.replace(/(嗯|恩|哦|好的|好|行|对|明白|收到|知道了|是的)/g, "");
  return cleaned.length <= 8 && withoutFillers.length === 0;
}

export interface RouteDecisionInput {
  utterance: string;
  conversationSummary: string;
  currentSeatId: string;
  turnIndex: number;
  timestampMs: number;
}

export interface RouteDecisionOutcome {
  targetSeat: SeatSpec;
  switched: boolean;
  escalated: boolean;
  trace: RoutingDecisionTrace;
}

/**
 * Dynamic seat router powered by Microsoft-Decision-1.
 * Enforces:
 * - Backchannel anti-flapping hold
 * - Hysteresis + margin gate (`P(top) >= switchThreshold`, `P(top) - P(cur) >= switchMargin`, `P(switch) >= switchGateThreshold`)
 * - Urgent escalation fast-path (`P(escalation) >= escalationThreshold`)
 * - Immediate `AbortController` cancellation on barge-in (`speech_started`)
 */
export class DecisionSeatRouter {
  private readonly decisionClient: IDecisionClient;
  private blueprint: Blueprint;
  private activeAbortController: AbortController | null = null;

  constructor(blueprint: Blueprint, decisionClient: IDecisionClient) {
    this.blueprint = blueprint;
    this.decisionClient = decisionClient;
  }

  updateBlueprint(blueprint: Blueprint): void {
    this.blueprint = blueprint;
  }

  abortInFlight(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
  }

  async decideSeat(input: RouteDecisionInput): Promise<RouteDecisionOutcome> {
    const seats = this.blueprint.seats;
    const currentSeat =
      seats.find((s) => s.id === input.currentSeatId) ??
      seats.find((s) => s.id === this.blueprint.defaultSeatId) ??
      seats[0]!;

    // 1. Backchannel anti-flapping hold
    if (isBackchannelUtterance(input.utterance)) {
      const probs: Record<string, number> = {};
      for (const s of seats) probs[s.id] = s.id === currentSeat.id ? 1 : 0;
      const trace: RoutingDecisionTrace = {
        turnIndex: input.turnIndex,
        timestampMs: input.timestampMs,
        previousSeatId: currentSeat.id,
        selectedSeatId: currentSeat.id,
        switched: false,
        reason: "backchannel_hold",
        probabilities: probs,
        shouldSwitchProb: 0,
        escalationProb: 0,
        escalated: false,
        latencyMs: 0,
        model: this.blueprint.routerConfig.deployment,
        aborted: false
      };
      return { targetSeat: currentSeat, switched: false, escalated: false, trace };
    }

    // Cancel any previous stale Decision-1 request before starting a new one
    this.abortInFlight();
    const controller = new AbortController();
    this.activeAbortController = controller;

    const options: DecisionChoiceOption[] = seats.map((s) => ({
      id: s.id,
      label: s.name,
      criteria: s.decisionCriteria,
      keywords: s.keywords
    }));

    try {
      const resp = await this.decisionClient.evaluateRouting({
        utterance: input.utterance,
        conversationSummary: input.conversationSummary,
        currentSeatId: currentSeat.id,
        seats: options,
        deployment: this.blueprint.routerConfig.deployment,
        signal: controller.signal
      });

      const cfg = this.blueprint.routerConfig;
      const currentProb = resp.seatProbabilities[currentSeat.id] ?? 0;
      const topSeat = seats.find((s) => s.id === resp.topSeatId) ?? currentSeat;
      const margin = resp.topSeatProb - currentProb;
      const escalationSeat = seats.find((s) => s.id === "complaint_escalation");

      let selectedSeat = currentSeat;
      let switched = false;
      let escalated = false;
      let reason = "stay_current_seat";

      if (
        escalationSeat &&
        resp.needsHumanEscalationProb >= cfg.escalationThreshold &&
        currentSeat.id !== escalationSeat.id
      ) {
        selectedSeat = escalationSeat;
        switched = true;
        escalated = true;
        reason = `escalation_fast_path(p=${resp.needsHumanEscalationProb.toFixed(2)})`;
      } else if (topSeat.id !== currentSeat.id) {
        const allowedTransition =
          currentSeat.allowedTransitions.length === 0 ||
          currentSeat.allowedTransitions.includes(topSeat.id);
        const passesThreshold = resp.topSeatProb >= cfg.switchThreshold;
        const passesMargin = margin >= cfg.switchMargin;
        const passesGate = resp.shouldSwitchProb >= cfg.switchGateThreshold;

        if (allowedTransition && passesThreshold && passesMargin && passesGate) {
          selectedSeat = topSeat;
          switched = true;
          escalated = topSeat.id === "complaint_escalation";
          reason = `decision1_switch(p=${resp.topSeatProb.toFixed(2)},margin=${margin.toFixed(2)},gate=${resp.shouldSwitchProb.toFixed(2)})`;
        } else {
          const blocks: string[] = [];
          if (!allowedTransition) blocks.push("transition_blocked");
          if (!passesThreshold) blocks.push(`p<${cfg.switchThreshold}`);
          if (!passesMargin) blocks.push(`margin<${cfg.switchMargin}`);
          if (!passesGate) blocks.push(`gate<${cfg.switchGateThreshold}`);
          reason = `hysteresis_hold(${blocks.join(",")})`;
        }
      } else {
        reason = `stay_top_seat(p=${resp.topSeatProb.toFixed(2)})`;
      }

      const trace: RoutingDecisionTrace = {
        turnIndex: input.turnIndex,
        timestampMs: input.timestampMs,
        previousSeatId: currentSeat.id,
        selectedSeatId: selectedSeat.id,
        switched,
        reason,
        probabilities: resp.seatProbabilities,
        shouldSwitchProb: resp.shouldSwitchProb,
        escalationProb: resp.needsHumanEscalationProb,
        escalated,
        latencyMs: resp.latencyMs,
        model: `${this.blueprint.routerConfig.deployment} (${resp.provider})`,
        aborted: false
      };

      return { targetSeat: selectedSeat, switched, escalated, trace };
    } catch (err) {
      const isAbort =
        controller.signal.aborted ||
        (err instanceof Error && (err.name === "AbortError" || /abort/i.test(err.message)));
      const probs: Record<string, number> = {};
      for (const s of seats) probs[s.id] = s.id === currentSeat.id ? 1 : 0;
      const trace: RoutingDecisionTrace = {
        turnIndex: input.turnIndex,
        timestampMs: input.timestampMs,
        previousSeatId: currentSeat.id,
        selectedSeatId: currentSeat.id,
        switched: false,
        reason: isAbort ? "aborted_on_barge_in" : `router_fallback_error: ${String(err)}`,
        probabilities: probs,
        shouldSwitchProb: 0,
        escalationProb: 0,
        escalated: false,
        latencyMs: 0,
        model: this.blueprint.routerConfig.deployment,
        aborted: isAbort
      };
      return { targetSeat: currentSeat, switched: false, escalated: false, trace };
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }
}
