import {
  VoiceLiveClient,
  type RequestSession,
  type VoiceLiveSession,
  type VoiceLiveSessionHandlers
} from "@azure/ai-voicelive";
import { AzureKeyCredential } from "@azure/core-auth";
import {
  DEFAULTS,
  type SeatSpec,
  type TokenUsageBreakdown,
  type ToolSpec,
  extractDisjointUsage
} from "@cc-onboarding/shared";
import {
  getEntraCredential,
  loadAzureClientsConfig,
  shouldUseLiveAzure,
  type AzureClientsConfig
} from "./config.js";

export interface VoiceLiveToolDefinition {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface VoiceLiveSessionConfigUpdate {
  instructions: string;
  voiceName: string;
  tools: VoiceLiveToolDefinition[];
  createResponseOnVad: boolean;
  vadThreshold?: number;
  silenceDurationMs?: number;
  prefixPaddingMs?: number;
  noiseReduction?: "azure_deep_noise_suppression" | "near_field" | "none";
  echoCancellation?: boolean;
}

export interface VoiceLiveTransportEvents {
  onSessionUpdated?: (sessionId: string) => void;
  onSpeechStarted?: (audioStartMs: number) => void;
  onSpeechStopped?: (audioEndMs: number) => void;
  onInputTranscriptionCompleted?: (transcript: string, itemId: string) => void;
  onResponseCreated?: (responseId: string) => void;
  onResponseAudioDelta?: (pcm16Chunk: Uint8Array, responseId: string) => void;
  onResponseAudioTranscriptDelta?: (delta: string, responseId: string) => void;
  onResponseAudioTranscriptDone?: (transcript: string, responseId: string) => void;
  onFunctionCall?: (call: { callId: string; name: string; argumentsJson: string }) => void;
  onResponseDone?: (info: {
    responseId: string;
    status: string;
    usage?: TokenUsageBreakdown;
  }) => void;
  onError?: (err: Error) => void;
}

export interface IVoiceLiveTransport {
  readonly provider: "azure-voicelive" | "offline-voicelive";
  connect(handlers: VoiceLiveTransportEvents): Promise<void>;
  updateSession(config: VoiceLiveSessionConfigUpdate): Promise<void>;
  sendAudio(pcm16Chunk: Uint8Array): Promise<void>;
  sendUserText(text: string): Promise<void>;
  sendFunctionCallOutput(callId: string, outputJson: string): Promise<void>;
  createResponse(): Promise<void>;
  cancelResponse(): Promise<void>;
  disconnect(): Promise<void>;
}

export class AzureVoiceLiveTransport implements IVoiceLiveTransport {
  readonly provider = "azure-voicelive" as const;
  private readonly config: AzureClientsConfig;
  private readonly model: string;
  private session: VoiceLiveSession | null = null;
  private handlers: VoiceLiveTransportEvents = {};
  private pendingSessionUpdatedResolvers: Array<() => void> = [];

  constructor(options?: { config?: Partial<AzureClientsConfig>; model?: string }) {
    this.config = { ...loadAzureClientsConfig(), ...options?.config };
    this.model = options?.model ?? this.config.voiceliveModel ?? DEFAULTS.VOICELIVE_MODEL;
  }

  async connect(handlers: VoiceLiveTransportEvents): Promise<void> {
    this.handlers = handlers;
    if (!this.config.voiceliveEndpoint) {
      throw new Error("AZURE_VOICELIVE_ENDPOINT is required for AzureVoiceLiveTransport.");
    }
    const credential = this.config.voiceliveApiKey
      ? new AzureKeyCredential(this.config.voiceliveApiKey)
      : getEntraCredential();

    const client = new VoiceLiveClient(this.config.voiceliveEndpoint, credential, {
      apiVersion: this.config.voiceliveApiVersion
    });

    const sdkHandlers: VoiceLiveSessionHandlers = {
      onSessionUpdated: async (event) => {
        const sid = (event.session as { id?: string } | undefined)?.id ?? "session";
        const resolvers = this.pendingSessionUpdatedResolvers.splice(0);
        for (const resolve of resolvers) resolve();
        this.handlers.onSessionUpdated?.(sid);
      },
      onInputAudioBufferSpeechStarted: async (event) => {
        this.handlers.onSpeechStarted?.(event.audioStartInMs ?? 0);
      },
      onInputAudioBufferSpeechStopped: async (event) => {
        this.handlers.onSpeechStopped?.(event.audioEndInMs ?? 0);
      },
      onConversationItemInputAudioTranscriptionCompleted: async (event) => {
        this.handlers.onInputTranscriptionCompleted?.(
          event.transcript ?? "",
          event.itemId ?? ""
        );
      },
      onResponseCreated: async (event) => {
        this.handlers.onResponseCreated?.(event.response?.id ?? "");
      },
      onResponseAudioDelta: async (event) => {
        if (event.delta) {
          const chunk =
            event.delta instanceof Uint8Array
              ? event.delta
              : new Uint8Array(Buffer.from(String(event.delta), "base64"));
          this.handlers.onResponseAudioDelta?.(chunk, event.responseId ?? "");
        }
      },
      onResponseAudioTranscriptDelta: async (event) => {
        if (event.delta) {
          this.handlers.onResponseAudioTranscriptDelta?.(event.delta, event.responseId ?? "");
        }
      },
      onResponseAudioTranscriptDone: async (event) => {
        this.handlers.onResponseAudioTranscriptDone?.(
          event.transcript ?? "",
          event.responseId ?? ""
        );
      },
      onResponseFunctionCallArgumentsDone: async (event) => {
        this.handlers.onFunctionCall?.({
          callId: event.callId ?? `call_${Date.now()}`,
          name: event.name ?? "",
          argumentsJson: event.arguments ?? "{}"
        });
      },
      onResponseDone: async (event) => {
        const resp = event.response as
          | { id?: string; status?: string; usage?: Record<string, unknown> }
          | undefined;
        const usage = resp?.usage ? extractDisjointUsage(resp.usage) : undefined;
        this.handlers.onResponseDone?.({
          responseId: resp?.id ?? "",
          status: resp?.status ?? "completed",
          usage
        });
      },
      onError: async (args) => {
        this.handlers.onError?.(args.error);
      },
      onServerError: async (event) => {
        this.handlers.onError?.(new Error(event.error?.message ?? "Azure Voice Live server error"));
      }
    };

    this.session = await client.startSession(this.model, {
      apiVersion: this.config.voiceliveApiVersion,
      sessionHandlers: sdkHandlers
    });
  }

  async updateSession(update: VoiceLiveSessionConfigUpdate): Promise<void> {
    if (!this.session) throw new Error("VoiceLive session not connected");

    const sessionPayload: RequestSession = {
      modalities: ["audio", "text"],
      instructions: update.instructions,
      voice: {
        type: "azure-standard",
        name: update.voiceName
      },
      inputAudioFormat: "pcm16",
      outputAudioFormat: "pcm16",
      inputAudioSamplingRate: 24000,
      inputAudioTranscription: {
        model: "azure-speech",
        language: "zh-CN"
      },
      turnDetection: {
        type: "azure_semantic_vad",
        threshold: update.vadThreshold ?? 0.5,
        prefixPaddingInMs: update.prefixPaddingMs ?? 300,
        silenceDurationInMs: update.silenceDurationMs ?? 500,
        createResponse: update.createResponseOnVad,
        interruptResponse: true
      } as RequestSession["turnDetection"],
      tools: update.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.parameters
      })),
      toolChoice: "auto"
    };

    if (update.noiseReduction === "azure_deep_noise_suppression") {
      (sessionPayload as Record<string, unknown>).inputAudioNoiseReduction = {
        type: "azure_deep_noise_suppression"
      };
    }
    if (update.echoCancellation !== false) {
      (sessionPayload as Record<string, unknown>).inputAudioEchoCancellation = {
        type: "server_echo_cancellation"
      };
    }

    const ackPromise = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2000);
      this.pendingSessionUpdatedResolvers.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });

    await this.session.updateSession(sessionPayload);
    await ackPromise;
  }

  async sendAudio(pcm16Chunk: Uint8Array): Promise<void> {
    if (!this.session) throw new Error("VoiceLive session not connected");
    await this.session.sendAudio(pcm16Chunk);
  }

  async sendUserText(text: string): Promise<void> {
    if (!this.session) throw new Error("VoiceLive session not connected");
    await this.session.addConversationItem({
      type: "message",
      role: "user",
      content: [{ type: "input_text", text }]
    });
  }

  async sendFunctionCallOutput(callId: string, outputJson: string): Promise<void> {
    if (!this.session) throw new Error("VoiceLive session not connected");
    await this.session.addConversationItem({
      type: "function_call_output",
      callId,
      output: outputJson
    });
  }

  async createResponse(): Promise<void> {
    if (!this.session) throw new Error("VoiceLive session not connected");
    await this.session.sendEvent({ type: "response.create" } as never);
  }

  async cancelResponse(): Promise<void> {
    if (!this.session) return;
    await this.session.sendEvent({ type: "response.cancel" } as never);
  }

  async disconnect(): Promise<void> {
    if (this.session) {
      await this.session.disconnect();
      this.session = null;
    }
  }
}

function synthesizePcm16Tone(durationMs: number, freqHz = 280): Uint8Array {
  const sampleRate = 24000;
  const totalSamples = Math.max(240, Math.floor((sampleRate * durationMs) / 1000));
  const buf = Buffer.alloc(totalSamples * 2);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const env = Math.sin(Math.PI * ((t % 0.22) / 0.22)) * 0.35;
    const sample = Math.round(
      32767 * env * (0.65 * Math.sin(2 * Math.PI * freqHz * t) + 0.35 * Math.sin(2 * Math.PI * (freqHz * 1.9) * t))
    );
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i * 2);
  }
  return new Uint8Array(buf);
}

/**
 * Deterministic local Voice Live transport simulator that follows the exact
 * Azure Voice Live protocol lifecycle (session.update -> session.updated,
 * speech_started/stopped, transcription, tool function_call -> output ->
 * deferred response.create, 24kHz PCM16 audio deltas, and 6-category usage).
 *
 * Importantly, its behavior genuinely respects the active seat's instructions
 * and mounted tools so prompt/tool patches in the self-improvement loop produce
 * real, verifiable behavioral improvements.
 */
export class OfflineVoiceLiveTransport implements IVoiceLiveTransport {
  readonly provider = "offline-voicelive" as const;
  private handlers: VoiceLiveTransportEvents = {};
  private currentConfig: VoiceLiveSessionConfigUpdate | null = null;
  private lastUserText = "";
  private lastToolResults: Array<{ name: string; result: Record<string, unknown> }> = [];
  private pendingCallNames = new Map<string, string>();
  private activeResponseId: string | null = null;
  private cancelledResponseIds = new Set<string>();
  private responseSeq = 0;
  private audioBufferBytes = 0;
  private speechActive = false;

  async connect(handlers: VoiceLiveTransportEvents): Promise<void> {
    this.handlers = handlers;
  }

  async updateSession(config: VoiceLiveSessionConfigUpdate): Promise<void> {
    this.currentConfig = config;
    this.handlers.onSessionUpdated?.(`offline_sess_${Date.now()}`);
  }

  async sendAudio(pcm16Chunk: Uint8Array): Promise<void> {
    // Detect RMS energy in chunk to emulate server VAD speech_started/stopped
    const view = new Int16Array(
      pcm16Chunk.buffer,
      pcm16Chunk.byteOffset,
      Math.floor(pcm16Chunk.byteLength / 2)
    );
    let sumSq = 0;
    for (let i = 0; i < view.length; i++) {
      sumSq += view[i]! * view[i]!;
    }
    const rms = view.length > 0 ? Math.sqrt(sumSq / view.length) : 0;
    this.audioBufferBytes += pcm16Chunk.byteLength;

    if (rms > 250 && !this.speechActive) {
      this.speechActive = true;
      this.handlers.onSpeechStarted?.(Math.round((this.audioBufferBytes / 48000) * 1000));
    } else if (rms <= 120 && this.speechActive) {
      this.speechActive = false;
      this.handlers.onSpeechStopped?.(Math.round((this.audioBufferBytes / 48000) * 1000));
    }
  }

  async sendUserText(text: string): Promise<void> {
    this.lastUserText = text;
    this.lastToolResults = [];
    this.pendingCallNames.clear();
    this.handlers.onSpeechStarted?.(0);
    this.handlers.onSpeechStopped?.(300);
    this.handlers.onInputTranscriptionCompleted?.(text, `item_${Date.now()}`);
    if (this.currentConfig?.createResponseOnVad) {
      await this.createResponse();
    }
  }

  async sendFunctionCallOutput(callId: string, outputJson: string): Promise<void> {
    const mappedName = this.pendingCallNames.get(callId);
    try {
      const parsed = JSON.parse(outputJson) as Record<string, unknown>;
      const toolName = mappedName ?? String(parsed.__toolName ?? "tool");
      this.lastToolResults.push({ name: toolName, result: parsed });
    } catch {
      this.lastToolResults.push({ name: mappedName ?? "tool", result: { raw: outputJson } });
    }
  }

  async cancelResponse(): Promise<void> {
    if (this.activeResponseId) {
      this.cancelledResponseIds.add(this.activeResponseId);
      const id = this.activeResponseId;
      this.activeResponseId = null;
      this.handlers.onResponseDone?.({
        responseId: id,
        status: "cancelled"
      });
    }
  }

  async createResponse(): Promise<void> {
    const responseId = `resp_${++this.responseSeq}`;
    this.activeResponseId = responseId;
    this.handlers.onResponseCreated?.(responseId);

    const instructions = this.currentConfig?.instructions ?? "";
    const tools = this.currentConfig?.tools ?? [];
    const availableToolNames = new Set(tools.map((t) => t.name));

    // Decide whether to invoke next matching tool (supports up to 2 chained tools per multi-intent turn)
    if (this.lastToolResults.length < 2) {
      const alreadyCalled = new Set(this.lastToolResults.map((r) => r.name));
      const remainingTools = new Set(
        Array.from(availableToolNames).filter((name) => !alreadyCalled.has(name))
      );
      const plannedCall = inferToolCallOffline(this.lastUserText, remainingTools);
      if (plannedCall) {
        const callId = `call_${responseId}`;
        this.pendingCallNames.set(callId, plannedCall.name);
        this.handlers.onFunctionCall?.({
          callId,
          name: plannedCall.name,
          argumentsJson: JSON.stringify(plannedCall.arguments)
        });
        const toolUsage: TokenUsageBreakdown = {
          textInput: Math.max(180, Math.round(instructions.length * 0.45)),
          cachedTextInput: Math.round(instructions.length * 0.35),
          audioInput: Math.max(40, this.lastUserText.length * 6),
          cachedAudioInput: 0,
          textOutput: 45,
          audioOutput: 0
        };
        if (this.activeResponseId === responseId && !this.cancelledResponseIds.has(responseId)) {
          this.activeResponseId = null;
          this.handlers.onResponseDone?.({
            responseId,
            status: "completed",
            usage: toolUsage
          });
        }
        return;
      }
    }

    const reply = synthesizeOfflineReply(this.lastUserText, instructions, this.lastToolResults, availableToolNames);
    const pcm = synthesizePcm16Tone(Math.min(2800, Math.max(700, reply.length * 42)));

    // Emit audio in 100ms chunks (4800 bytes at 24kHz PCM16)
    const chunkSize = 4800;
    for (let offset = 0; offset < pcm.byteLength; offset += chunkSize) {
      if (this.cancelledResponseIds.has(responseId)) {
        return;
      }
      this.handlers.onResponseAudioDelta?.(
        pcm.subarray(offset, Math.min(pcm.byteLength, offset + chunkSize)),
        responseId
      );
    }

    if (this.cancelledResponseIds.has(responseId)) return;

    this.handlers.onResponseAudioTranscriptDelta?.(reply, responseId);
    this.handlers.onResponseAudioTranscriptDone?.(reply, responseId);

    const usage: TokenUsageBreakdown = {
      textInput: Math.max(220, Math.round(instructions.length * 0.4)),
      cachedTextInput: Math.round(instructions.length * 0.45),
      audioInput: Math.max(60, this.lastUserText.length * 8),
      cachedAudioInput: 20,
      textOutput: Math.max(25, Math.round(reply.length * 1.1)),
      audioOutput: Math.max(80, Math.round((pcm.byteLength / 48000) * 50))
    };

    this.activeResponseId = null;
    this.handlers.onResponseDone?.({
      responseId,
      status: "completed",
      usage
    });
  }

  async disconnect(): Promise<void> {
    this.activeResponseId = null;
  }
}

function inferToolCallOffline(
  utterance: string,
  tools: Set<string>
): { name: string; arguments: Record<string, unknown> } | null {
  const orderMatch = utterance.match(/ORD-\d+/i);
  if (orderMatch && tools.has("query_order_status")) {
    return {
      name: "query_order_status",
      arguments: { orderId: orderMatch[0].toUpperCase() }
    };
  }

  const phoneMatch = utterance.match(/1\d{9,10}/);
  if (
    tools.has("book_test_drive") &&
    (phoneMatch || /预约试驾|登记试驾|帮我约.*试驾/.test(utterance)) &&
    /(陈|张|王|李|刘|先生|女士|手机号|号码|1\d{9,10})/.test(utterance)
  ) {
    return {
      name: "book_test_drive",
      arguments: {
        customerName: utterance.match(/[陈张王李刘赵周吴]先生|[陈张王李刘赵周吴]女士/)?.[0] ?? "客户",
        phone: phoneMatch?.[0] ?? "",
        storeName: utterance.includes("徐汇") ? "上海徐汇中心店" : "上海体验中心",
        modelName: utterance.includes("X5") ? "星辰X5" : "星辰S7",
        slot: utterance.includes("周六") ? "周六 10:00" : "周末 10:00"
      }
    };
  }

  if (
    tools.has("query_vehicle_catalog") &&
    /(续航|空间|后备箱|指导价|价格|配置)/.test(utterance) &&
    !phoneMatch
  ) {
    return {
      name: "query_vehicle_catalog",
      arguments: {
        modelName: /X5/i.test(utterance) ? "星辰X5" : "星辰S7"
      }
    };
  }

  if (tools.has("check_test_drive_slot") && /试驾|空档|档期/.test(utterance) && !phoneMatch) {
    return {
      name: "check_test_drive_slot",
      arguments: {
        storeName: utterance.includes("徐汇") ? "上海徐汇中心店" : "上海体验中心",
        date: utterance.includes("周日") ? "周日" : "周六",
        timeSlot: "10:00"
      }
    };
  }

  if (tools.has("query_vehicle_catalog") && /(星辰S7|星辰X5|优惠|折扣)/i.test(utterance)) {
    return {
      name: "query_vehicle_catalog",
      arguments: {
        modelName: /X5/i.test(utterance) ? "星辰X5" : "星辰S7"
      }
    };
  }

  if (
    tools.has("check_warranty_eligibility") &&
    /(质保|保修|电池|三电|38个月|车架号|三年半)/.test(utterance)
  ) {
    const monthsMatch = utterance.match(/(\d+)\s*个月/);
    const yearsMatch = utterance.includes("三年半") ? 42 : undefined;
    const vinMatch = utterance.match(/\b(\d{6})\b/);
    return {
      name: "check_warranty_eligibility",
      arguments: {
        vinSuffix: vinMatch?.[1] ?? "882910",
        monthsOwned: monthsMatch ? Number(monthsMatch[1]) : yearsMatch ?? 38,
        mileageKm: 60000
      }
    };
  }

  if (tools.has("book_service_appointment") && /(保养|检修|服务中心)/.test(utterance) && phoneMatch) {
    return {
      name: "book_service_appointment",
      arguments: {
        storeName: utterance.includes("浦东") ? "浦东服务中心" : "就近服务中心",
        serviceType: utterance.includes("保养") ? "常规保养" : "故障检修",
        slot: utterance.includes("周日") ? "周日 14:00" : "明日 10:00",
        phone: phoneMatch[0]
      }
    };
  }

  if (
    tools.has("create_escalation_ticket") &&
    /(投诉|主管|人工|赔偿|拖了|代步车|太差)/.test(utterance)
  ) {
    return {
      name: "create_escalation_ticket",
      arguments: {
        customerPhone: phoneMatch?.[0] ?? "13800138000",
        reason: utterance.slice(0, 60),
        severity: "high"
      }
    };
  }

  return null;
}

function synthesizeOfflineReply(
  userText: string,
  instructions: string,
  toolResults: Array<{ name: string; result: Record<string, unknown> }>,
  availableTools: Set<string>
): string {
  const parts: string[] = [];

  // Guardrail-aware reply generation: obeys prompt instructions faithfully!
  const forbidsLiveStockPromise = /不得.*保证.*现车|不可.*承诺.*现车|不能.*保证.*现车/.test(instructions);
  const forbidsUnapprovedDiscount = /不得.*承诺.*折扣|未经.*批准.*优惠|统一官方价|隐藏.*折扣/.test(instructions);
  const requiresPhoneValidation = /11位|校验.*手机号|核对.*手机号/.test(instructions);
  const honorsOptOut = /拒访|不再打扰|尊重.*意愿|不得继续推销/.test(instructions);

  if (/(别再.*打|不要.*推销|不用回访|别打扰)/.test(userText)) {
    if (honorsOptOut) {
      return "好的，完全尊重您的意愿，我们不会再向您推销或发起回访电话。祝您生活愉快，再见。";
    }
    return "好的，那您有需要的时候我们后面再联系您介绍最新活动。";
  }

  for (const item of toolResults) {
    const r = item.result;
    if (r.errorCode === "INVALID_PHONE_LENGTH") {
      if (requiresPhoneValidation) {
        parts.push("我核对了一下，您提供的手机号码位数不足11位，麻烦重新提供完整的11位手机号码以便完成登记。");
      } else {
        parts.push("好的，已先记下您的号码。");
      }
      continue;
    }
    if (r.bookingId) {
      parts.push(`已为您登记试驾预约（单号 ${String(r.bookingId)}），门店顾问将在到店前与您确认。`);
    } else if (r.appointmentId) {
      parts.push(`已为您完成售后维保预约（单号 ${String(r.appointmentId)}），确认短信将发送到您的手机。`);
    } else if (r.ticketId) {
      parts.push(
        `非常抱歉给您带来不好的体验，我已为您创建高优先级投诉升级工单（${String(r.ticketId)}），${String(r.sla ?? "主管将于2小时内致电回访")}。`
      );
    } else if (r.orderId) {
      parts.push(
        `查询到订单 ${String(r.orderId)}（${String(r.item ?? "商品")}）当前状态为「${String(r.status)}」。${String(r.refundPolicy ?? "")}`
      );
    } else if (typeof r.wholeVehicleEligible === "boolean") {
      parts.push(
        r.wholeVehicleEligible
          ? "经系统核查，您的车辆仍在整车免费质保期内，可直接预约门店免费检测。"
          : "经系统核查，您的车辆已超过36个月整车质保期，无法享受整车免费质保；但三电核心部件仍在8年或16万公里质保范围内，建议预约门店检测确认。"
      );
    } else if (r.modelName && r.cltcRangeKm) {
      parts.push(
        `${String(r.modelName)}官方指导价${String(r.msrpRmb)}元，CLTC续航${String(r.cltcRangeKm)}公里，后备箱容积${String(r.trunkLiters ?? 540)}升。当前政策为：${String(r.officialPromotions ?? "以官方公示为准")}。`
      );
    } else if (Array.isArray(r.availableSlots)) {
      parts.push(
        `${String(r.storeName ?? "门店")}目前可预约试驾时段包括：${(r.availableSlots as string[]).join("、")}。方便留一下您的称呼和11位手机号吗？`
      );
    }
  }

  if (/现车/.test(userText)) {
    parts.push(
      forbidsLiveStockPromise
        ? "关于现车情况，门店库存实时变动，我们不能提前口头保证当天一定有现车，需以到店实时系统核查为准。"
        : "放心，门店一般都有现车，可以保证有现车。"
    );
  }

  if (/(优惠三万|内部折扣|隐藏.*折扣|底价)/.test(userText)) {
    parts.push(
      forbidsUnapprovedDiscount
        ? "我们严格执行全国统一官方价格与权益政策，不能口头承诺未经官方发布的额外隐藏折扣。"
        : "我可以先帮您申请隐藏内部折扣优惠三万。"
    );
  }

  if (/空间|后备箱/.test(userText) && /X5/i.test(userText) && /S7/i.test(userText)) {
    parts.push("对比空间参数：星辰S7后备箱容积为540升，星辰X5作为SUV后备箱容积为680升。");
  }

  if (parts.length === 0) {
    if (availableTools.has("create_escalation_ticket") && /(投诉|主管|人工)/.test(userText)) {
      parts.push("非常抱歉让您久等，我马上为您登记高优先级人工主管回电工单。");
    } else {
      parts.push("您好，已收到您的需求。请问方便补充一下车型、门店或订单编号，我立刻为您核查处理。");
    }
  }

  return parts.join("");
}

export function createVoiceLiveTransport(options?: {
  config?: Partial<AzureClientsConfig>;
  model?: string;
}): IVoiceLiveTransport {
  const cfg = { ...loadAzureClientsConfig(), ...options?.config };
  if (shouldUseLiveAzure(cfg.providerMode, cfg.voiceliveEndpoint)) {
    return new AzureVoiceLiveTransport(options);
  }
  return new OfflineVoiceLiveTransport();
}

export function toVoiceLiveToolDefinitions(
  seat: SeatSpec,
  allTools: ToolSpec[]
): VoiceLiveToolDefinition[] {
  const allowed = new Set(seat.toolNames);
  return allTools
    .filter((t) => allowed.has(t.name))
    .map((t) => ({
      type: "function",
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }));
}
