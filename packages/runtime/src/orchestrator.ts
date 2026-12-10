import {
  createVoiceLiveTransport,
  Decision1Client,
  toVoiceLiveToolDefinitions,
  type IDecisionClient,
  type IVoiceLiveTransport
} from "@cc-onboarding/azure-clients";
import {
  addUsage,
  calculateCostUsd,
  emptyUsage,
  type Blueprint,
  type RoutingDecisionTrace,
  type RoutingMode,
  type SeatSpec,
  type TokenUsageBreakdown,
  type ToolCallTrace,
  type TranscriptTurn
} from "@cc-onboarding/shared";
import { DecisionSeatRouter } from "./decision-router.js";
import {
  SimulatedPlaybackQueue,
  type AudibleAudioSegment,
  type BargeInFlushResult
} from "./playback-queue.js";
import { SeatToolExecutor } from "./tool-executor.js";

export type RuntimeEvent =
  | { type: "session_ready"; timestampMs: number; seatId: string; provider: string }
  | { type: "speech_started"; timestampMs: number; flush: BargeInFlushResult }
  | { type: "speech_stopped"; timestampMs: number }
  | { type: "user_transcript"; timestampMs: number; turnIndex: number; text: string }
  | { type: "decision_evaluated"; timestampMs: number; trace: RoutingDecisionTrace }
  | { type: "seat_switched"; timestampMs: number; fromSeatId: string; toSeatId: string; reason: string }
  | { type: "tool_executed"; timestampMs: number; trace: ToolCallTrace }
  | { type: "agent_audio_delta"; timestampMs: number; responseId: string; pcm16: Uint8Array }
  | { type: "agent_transcript_delta"; timestampMs: number; responseId: string; delta: string }
  | { type: "agent_transcript_done"; timestampMs: number; turnIndex: number; seatId: string; text: string }
  | { type: "response_done"; timestampMs: number; responseId: string; status: string; usage?: TokenUsageBreakdown }
  | { type: "error"; timestampMs: number; message: string };

export interface TurnExecutionResult {
  turnIndex: number;
  userText: string;
  agentText: string;
  seatId: string;
  switched: boolean;
  routingTrace: RoutingDecisionTrace;
  toolTraces: ToolCallTrace[];
  ttfaMs?: number;
  bargeInStopLatencyMs?: number;
  responseStatus: string;
}

export interface OrchestratorSnapshot {
  sessionId: string;
  activeSeatId: string;
  routingMode: RoutingMode;
  provider: string;
  transcript: TranscriptTurn[];
  routingTraces: RoutingDecisionTrace[];
  toolTraces: ToolCallTrace[];
  usage: TokenUsageBreakdown;
  totalUsd: number;
  audibleSegments: AudibleAudioSegment[];
  eventLog: Array<{ timestampMs: number; type: string; payload?: unknown }>;
}

/**
 * Azure Voice Live + Microsoft-Decision-1 Dynamic Seat Hot-Swap Orchestrator.
 *
 * Implements all mandatory production invariants:
 * 1. `pre_turn_gate` (default: VAD create_response=false -> Decision-1 -> session.update -> response.create)
 *    and toggleable `async_next_turn` mode.
 * 2. Unconditional `playbackQueue.flushOnBargeIn(now)` + `router.abortInFlight()` on EVERY `speech_started`.
 * 3. Deferred post-tool `response.create` waiting for `onResponseDone` + `status==="completed"` + `!userCurrentlySpeaking`.
 * 4. Turn attribution isolation (`currentResponseBelongsToActiveTurn`) preventing stale response corruption.
 * 5. Dynamic playback-wait timeout (`remainingBufferedMs + 5000`, capped at 90s).
 * 6. Exact 6-category disjoint usage accumulation.
 */
export class VoiceLiveSeatOrchestrator {
  readonly sessionId: string;
  private blueprint: Blueprint;
  private readonly transport: IVoiceLiveTransport;
  private readonly router: DecisionSeatRouter;
  private readonly toolExecutor: SeatToolExecutor;
  readonly playbackQueue = new SimulatedPlaybackQueue();

  private activeSeat: SeatSpec;
  private routingMode: RoutingMode;
  private startedAtMs = Date.now();
  private turnCounter = 0;

  // Mandatory state machines for race-free Voice Live orchestration
  private userCurrentlySpeaking = false;
  private pendingToolResponseCreate = false;
  private pendingToolExecutions = 0;
  private lastToolResponseDoneStatus: string | null = null;
  private activeTurnStartOffsetMs = 0;
  private currentResponseId: string | null = null;
  private currentResponseBelongsToActiveTurn = true;
  private currentTurnFirstAudioMs: number | undefined;
  private currentTurnBargeInStopMs: number | undefined;
  private currentTurnAgentText = "";
  private activeTurnToolTraces: ToolCallTrace[] = [];

  private pendingTurnResolver: (() => void) | null = null;
  private transcript: TranscriptTurn[] = [];
  private routingTraces: RoutingDecisionTrace[] = [];
  private toolTraces: ToolCallTrace[] = [];
  private usage: TokenUsageBreakdown = emptyUsage();
  private eventLog: Array<{ timestampMs: number; type: string; payload?: unknown }> = [];
  private listeners = new Set<(event: RuntimeEvent) => void>();

  constructor(options: {
    sessionId?: string;
    blueprint: Blueprint;
    initialSeatId?: string;
    routingMode?: RoutingMode;
    transport?: IVoiceLiveTransport;
    decisionClient?: IDecisionClient;
    allowHttpTools?: boolean;
  }) {
    this.sessionId = options.sessionId ?? `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.blueprint = options.blueprint;
    this.routingMode = options.routingMode ?? options.blueprint.voiceConfig.routingMode;
    this.transport =
      options.transport ??
      createVoiceLiveTransport({ model: options.blueprint.voiceConfig.model });
    const decisionClient = options.decisionClient ?? new Decision1Client();
    this.router = new DecisionSeatRouter(options.blueprint, decisionClient);
    this.toolExecutor = new SeatToolExecutor(options.blueprint.tools, {
      allowHttpExecution: options.allowHttpTools ?? false
    });

    const initialId = options.initialSeatId ?? options.blueprint.defaultSeatId;
    this.activeSeat =
      options.blueprint.seats.find((s) => s.id === initialId) ?? options.blueprint.seats[0]!;
  }

  onEvent(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private nowOffsetMs(): number {
    return Math.max(0, Date.now() - this.startedAtMs);
  }

  private emit(event: RuntimeEvent): void {
    this.eventLog.push({
      timestampMs: event.timestampMs,
      type: event.type,
      payload:
        event.type === "agent_audio_delta"
          ? { responseId: event.responseId, bytes: event.pcm16.byteLength }
          : event
    });
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  getActiveSeat(): SeatSpec {
    return this.activeSeat;
  }

  setRoutingMode(mode: RoutingMode): void {
    this.routingMode = mode;
  }

  async connect(): Promise<void> {
    this.startedAtMs = Date.now();
    await this.transport.connect({
      onSpeechStarted: () => this.handleSpeechStarted(),
      onSpeechStopped: () => this.handleSpeechStopped(),
      onInputTranscriptionCompleted: (text) => {
        // Trigger live audio-turn routing when user speaks via WebSocket mic
        if (!this.pendingTurnResolver && text.trim().length > 0) {
          void this.routeAndRespondToLiveTranscript(text.trim());
        }
      },
      onResponseCreated: (responseId) => {
        const createdAt = this.nowOffsetMs();
        this.currentResponseId = responseId;
        this.currentResponseBelongsToActiveTurn = createdAt >= this.activeTurnStartOffsetMs;
        this.lastToolResponseDoneStatus = null;
      },
      onResponseAudioDelta: (pcm16, responseId) => {
        if (!this.currentResponseBelongsToActiveTurn) return;
        const now = this.nowOffsetMs();
        if (this.currentTurnFirstAudioMs === undefined) {
          this.currentTurnFirstAudioMs = Math.max(0, now - this.activeTurnStartOffsetMs);
        }
        this.playbackQueue.enqueue(pcm16, now, responseId);
        this.emit({ type: "agent_audio_delta", timestampMs: now, responseId, pcm16 });
      },
      onResponseAudioTranscriptDelta: (delta, responseId) => {
        if (!this.currentResponseBelongsToActiveTurn) return;
        this.currentTurnAgentText += delta;
        this.emit({
          type: "agent_transcript_delta",
          timestampMs: this.nowOffsetMs(),
          responseId,
          delta
        });
      },
      onResponseAudioTranscriptDone: (transcript) => {
        if (!this.currentResponseBelongsToActiveTurn) return;
        if (transcript) this.currentTurnAgentText = transcript;
      },
      onFunctionCall: (call) => {
        void this.handleFunctionCall(call);
      },
      onResponseDone: (info) => {
        this.handleResponseDone(info);
      },
      onError: (err) => {
        this.emit({ type: "error", timestampMs: this.nowOffsetMs(), message: err.message });
      }
    });

    await this.applySeatToSession(this.activeSeat);
    this.emit({
      type: "session_ready",
      timestampMs: this.nowOffsetMs(),
      seatId: this.activeSeat.id,
      provider: this.transport.provider
    });
  }

  async disconnect(): Promise<void> {
    this.router.abortInFlight();
    await this.transport.disconnect();
  }

  private handleSpeechStarted(): void {
    const now = this.nowOffsetMs();
    this.userCurrentlySpeaking = true;
    // Invariant 2: Unconditional local playback flush + abort in-flight Decision-1 on EVERY speech_started
    const flush = this.playbackQueue.flushOnBargeIn(now);
    this.router.abortInFlight();
    // Invariant 3: Never fire a deferred post-tool response.create after user interrupts
    this.pendingToolResponseCreate = false;
    if (flush.hadActiveAudio) {
      this.currentTurnBargeInStopMs = Math.max(1, Math.round(now - flush.flushedAtMs));
      void this.transport.cancelResponse();
    }
    this.emit({ type: "speech_started", timestampMs: now, flush });
  }

  private handleSpeechStopped(): void {
    this.userCurrentlySpeaking = false;
    this.emit({ type: "speech_stopped", timestampMs: this.nowOffsetMs() });
  }

  private async handleFunctionCall(call: {
    callId: string;
    name: string;
    argumentsJson: string;
  }): Promise<void> {
    this.pendingToolExecutions += 1;
    this.pendingToolResponseCreate = true;

    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(call.argumentsJson || "{}") as Record<string, unknown>;
    } catch {
      args = {};
    }

    const trace = await this.toolExecutor.execute({
      turnIndex: Math.max(0, this.turnCounter - 1),
      callId: call.callId,
      seat: this.activeSeat,
      toolName: call.name,
      argumentsObj: args
    });

    this.toolTraces.push(trace);
    this.activeTurnToolTraces.push(trace);
    this.emit({ type: "tool_executed", timestampMs: this.nowOffsetMs(), trace });

    const payloadObj =
      trace.result && typeof trace.result === "object" && !Array.isArray(trace.result)
        ? { ...(trace.result as Record<string, unknown>), __toolName: call.name }
        : { result: trace.result, __toolName: call.name };
    await this.transport.sendFunctionCallOutput(call.callId, JSON.stringify(payloadObj));

    this.pendingToolExecutions -= 1;

    // If the tool-calling response.done already fired while tool was executing, trigger deferred response.create now
    if (
      this.pendingToolExecutions === 0 &&
      this.pendingToolResponseCreate &&
      this.lastToolResponseDoneStatus === "completed" &&
      !this.userCurrentlySpeaking
    ) {
      this.pendingToolResponseCreate = false;
      this.lastToolResponseDoneStatus = null;
      await this.transport.createResponse();
    }
  }

  private handleResponseDone(info: {
    responseId: string;
    status: string;
    usage?: TokenUsageBreakdown;
  }): void {
    const now = this.nowOffsetMs();
    if (info.usage) {
      this.usage = addUsage(this.usage, info.usage);
    }

    this.emit({
      type: "response_done",
      timestampMs: now,
      responseId: info.responseId,
      status: info.status,
      usage: info.usage
    });

    // Invariant 4: Ignore stale/cancelled responses from prior turns
    if (!this.currentResponseBelongsToActiveTurn) {
      return;
    }

    // Invariant 3: Deferred post-tool response.create ONLY if completed AND user not speaking
    if (this.pendingToolResponseCreate) {
      if (info.status !== "completed" || this.userCurrentlySpeaking) {
        this.pendingToolResponseCreate = false;
        this.lastToolResponseDoneStatus = null;
        this.pendingTurnResolver?.();
        return;
      }
      if (this.pendingToolExecutions === 0) {
        this.pendingToolResponseCreate = false;
        this.lastToolResponseDoneStatus = null;
        void this.transport.createResponse();
        return;
      }
      // Tool still running; handleFunctionCall will trigger createResponse upon completion
      this.lastToolResponseDoneStatus = info.status;
      return;
    }

    if (this.currentTurnAgentText.trim().length > 0) {
      const turnIdx = Math.max(0, this.turnCounter - 1);
      this.transcript.push({
        turnIndex: this.transcript.length,
        speaker: "agent",
        text: this.currentTurnAgentText.trim(),
        startMs: this.activeTurnStartOffsetMs,
        endMs: now,
        seatHint: this.activeSeat.id,
        toolCalls: this.activeTurnToolTraces.map((t) => ({
          name: t.toolName,
          arguments: t.arguments,
          result: t.result
        }))
      });
      this.emit({
        type: "agent_transcript_done",
        timestampMs: now,
        turnIndex: turnIdx,
        seatId: this.activeSeat.id,
        text: this.currentTurnAgentText.trim()
      });
    }

    this.pendingTurnResolver?.();
  }

  private buildConversationSummary(): string {
    const windowTurns = this.blueprint.routerConfig.historyWindowTurns * 2;
    return this.transcript
      .slice(-windowTurns)
      .map((t) => `${t.speaker === "customer" ? "客户" : "坐席"}: ${t.text}`)
      .join("\n");
  }

  private async applySeatToSession(seat: SeatSpec): Promise<void> {
    const tools = toVoiceLiveToolDefinitions(seat, this.blueprint.tools);
    const voiceName = seat.voiceOverride ?? this.blueprint.voiceConfig.voiceName;
    const vc = this.blueprint.voiceConfig;

    await this.transport.updateSession({
      instructions: seat.promptMarkdown,
      voiceName,
      tools,
      createResponseOnVad: this.routingMode === "async_next_turn",
      vadThreshold: vc.threshold,
      silenceDurationMs: vc.silenceDurationMs,
      prefixPaddingMs: vc.prefixPaddingMs,
      noiseReduction: "azure_deep_noise_suppression",
      echoCancellation: true
    });
  }

  async forceSwitchSeat(targetSeatId: string, reason = "manual_override"): Promise<SeatSpec> {
    const target = this.blueprint.seats.find((s) => s.id === targetSeatId);
    if (!target) {
      throw new Error(`Seat '${targetSeatId}' not found in blueprint '${this.blueprint.id}'`);
    }
    const prevId = this.activeSeat.id;
    this.activeSeat = target;
    await this.applySeatToSession(target);
    this.emit({
      type: "seat_switched",
      timestampMs: this.nowOffsetMs(),
      fromSeatId: prevId,
      toSeatId: target.id,
      reason
    });
    return target;
  }

  async sendAudioChunk(pcm16Chunk: Uint8Array): Promise<void> {
    await this.transport.sendAudio(pcm16Chunk);
  }

  simulateBargeIn(): BargeInFlushResult {
    this.handleSpeechStarted();
    const last = this.eventLog[this.eventLog.length - 1];
    const payload = last?.payload as { flush?: BargeInFlushResult } | undefined;
    return payload?.flush ?? { flushedAtMs: this.nowOffsetMs(), droppedMs: 0, hadActiveAudio: false };
  }

  private async routeAndRespondToLiveTranscript(text: string): Promise<void> {
    await this.runUserTurn(text, { alreadySentViaAudio: true });
  }

  async handleUserTextTurn(
    userText: string,
    options?: { bargeInBeforeSend?: boolean }
  ): Promise<TurnExecutionResult> {
    if (options?.bargeInBeforeSend) {
      this.handleSpeechStarted();
      this.handleSpeechStopped();
    }
    return this.runUserTurn(userText, { alreadySentViaAudio: false });
  }

  private async runUserTurn(
    userText: string,
    options: { alreadySentViaAudio: boolean }
  ): Promise<TurnExecutionResult> {
    const turnIndex = this.turnCounter++;
    const turnStartMs = this.nowOffsetMs();
    this.activeTurnStartOffsetMs = turnStartMs;
    this.currentTurnAgentText = "";
    this.currentTurnFirstAudioMs = undefined;
    this.currentTurnBargeInStopMs = undefined;
    this.activeTurnToolTraces = [];
    this.pendingToolResponseCreate = false;
    this.lastToolResponseDoneStatus = null;

    this.transcript.push({
      turnIndex: this.transcript.length,
      speaker: "customer",
      text: userText,
      startMs: turnStartMs,
      endMs: turnStartMs + 300,
      toolCalls: []
    });
    this.emit({ type: "user_transcript", timestampMs: turnStartMs, turnIndex, text: userText });

    const summary = this.buildConversationSummary();
    let routingOutcome = await this.router.decideSeat({
      utterance: userText,
      conversationSummary: summary,
      currentSeatId: this.activeSeat.id,
      turnIndex,
      timestampMs: this.nowOffsetMs()
    });

    this.routingTraces.push(routingOutcome.trace);
    this.emit({
      type: "decision_evaluated",
      timestampMs: this.nowOffsetMs(),
      trace: routingOutcome.trace
    });

    if (routingOutcome.switched) {
      const fromSeatId = this.activeSeat.id;
      this.activeSeat = routingOutcome.targetSeat;
      await this.applySeatToSession(this.activeSeat);
      this.emit({
        type: "seat_switched",
        timestampMs: this.nowOffsetMs(),
        fromSeatId,
        toSeatId: this.activeSeat.id,
        reason: routingOutcome.trace.reason
      });
    }

    // Prepare completion promise with dynamic playback-wait timeout (Invariant 5)
    const waitForTurnDone = new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.pendingTurnResolver = null;
        resolve();
      };
      this.pendingTurnResolver = done;
      const timeoutMs = this.playbackQueue.computeWaitTimeoutMs(this.nowOffsetMs(), 90_000);
      const timer = setTimeout(done, timeoutMs);
    });

    if (!options.alreadySentViaAudio) {
      await this.transport.sendUserText(userText);
    }

    if (this.routingMode === "pre_turn_gate") {
      await this.transport.createResponse();
    }

    await waitForTurnDone;

    return {
      turnIndex,
      userText,
      agentText: this.currentTurnAgentText.trim(),
      seatId: this.activeSeat.id,
      switched: routingOutcome.switched,
      routingTrace: routingOutcome.trace,
      toolTraces: [...this.activeTurnToolTraces],
      ttfaMs: this.currentTurnFirstAudioMs,
      bargeInStopLatencyMs: this.currentTurnBargeInStopMs,
      responseStatus: "completed"
    };
  }

  getSnapshot(): OrchestratorSnapshot {
    const cost = calculateCostUsd(this.usage, this.blueprint.voiceConfig.model);
    return {
      sessionId: this.sessionId,
      activeSeatId: this.activeSeat.id,
      routingMode: this.routingMode,
      provider: this.transport.provider,
      transcript: [...this.transcript],
      routingTraces: [...this.routingTraces],
      toolTraces: [...this.toolTraces],
      usage: { ...this.usage },
      totalUsd: cost.totalUsd,
      audibleSegments: this.playbackQueue.exportAudibleSegments(),
      eventLog: [...this.eventLog]
    };
  }
}
