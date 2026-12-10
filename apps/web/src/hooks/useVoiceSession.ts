import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type {
  RoutingDecisionTrace,
  RoutingMode,
  TokenUsageBreakdown,
  ToolCallTrace
} from "../lib/types";

export interface VoiceSeatSummary {
  id: string;
  name: string;
  description: string;
  toolNames: string[];
}

export interface VoiceSessionMeta {
  projectId: string;
  sessionId: string;
  variant: "stable" | "canary" | "preview_ref";
  versionTag: string;
  bucketPercent?: number;
  provider: string;
  model: string;
  voiceName: string;
  decisionDeployment: string;
  routingMode: RoutingMode;
  activeSeatId: string;
  seats: VoiceSeatSummary[];
}

export interface ChatTurnItem {
  id: string;
  speaker: "customer" | "agent" | "system";
  text: string;
  seatId?: string;
  timestamp: string;
  streaming?: boolean;
  decision?: RoutingDecisionTrace;
  toolCalls?: ToolCallTrace[];
}

export interface LiveTelemetry {
  activeSeatId: string;
  turnCount: number;
  usage: TokenUsageBreakdown;
  agentTotalUsd: number;
  agentUsdPerMin: number;
  durationMs: number;
  variant: "stable" | "canary" | "preview_ref";
  versionTag: string;
  bucketPercent?: number;
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function useVoiceSession() {
  const [wsStatus, setWsStatus] = useState<"disconnected" | "connecting" | "connected">("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [sessionMeta, setSessionMeta] = useState<VoiceSessionMeta | null>(null);
  const [activeSeatId, setActiveSeatId] = useState<string>("");
  const [routingMode, setRoutingModeState] = useState<RoutingMode>("pre_turn_gate");
  const [messages, setMessages] = useState<ChatTurnItem[]>([]);
  const [decisions, setDecisions] = useState<RoutingDecisionTrace[]>([]);
  const [toolTraces, setToolTraces] = useState<ToolCallTrace[]>([]);
  const [telemetry, setTelemetry] = useState<LiveTelemetry | null>(null);
  const [isMicActive, setIsMicActive] = useState(false);
  const [isAgentSpeaking, setIsAgentSpeaking] = useState(false);
  const [micRms, setMicRms] = useState(0);
  const [audioMuted, setAudioMuted] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const playbackNodeRef = useRef<AudioWorkletNode | null>(null);
  const captureNodeRef = useRef<AudioWorkletNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioMutedRef = useRef(false);
  const activeSeatRef = useRef("");
  const fallbackNextPlayTimeRef = useRef(0);
  const fallbackSourcesRef = useRef<AudioBufferSourceNode[]>([]);

  useEffect(() => {
    audioMutedRef.current = audioMuted;
  }, [audioMuted]);

  const flushPlayback = useCallback(() => {
    if (playbackNodeRef.current) {
      playbackNodeRef.current.port.postMessage({ type: "flush" });
    }
    for (const src of fallbackSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    fallbackSourcesRef.current = [];
    if (audioCtxRef.current) {
      fallbackNextPlayTimeRef.current = audioCtxRef.current.currentTime;
    }
    setIsAgentSpeaking(false);
  }, []);

  const ensureAudioContext = useCallback(async () => {
    if (audioCtxRef.current) {
      if (audioCtxRef.current.state === "suspended") {
        await audioCtxRef.current.resume();
      }
      return audioCtxRef.current;
    }
    const ctx = new AudioContext();
    audioCtxRef.current = ctx;
    if (ctx.audioWorklet) {
      try {
        await ctx.audioWorklet.addModule("/pcm16-worklet.js");
        const playback = new AudioWorkletNode(ctx, "pcm16-playback-processor", {
          processorOptions: { sourceSampleRate: 24000 }
        });
        playback.port.onmessage = (ev) => {
          if (ev.data?.type === "playback_state") {
            setIsAgentSpeaking(Boolean(ev.data.playing));
          }
        };
        playback.connect(ctx.destination);
        playbackNodeRef.current = playback;
      } catch {
        // Fallback to AudioBufferSourceNode if AudioWorklet cannot load
        playbackNodeRef.current = null;
      }
    }
    return ctx;
  }, []);

  const enqueuePcm16Audio = useCallback(
    async (pcm16Base64: string, sampleRateHz = 24000) => {
      if (audioMutedRef.current || !pcm16Base64) return;
      try {
        const ctx = await ensureAudioContext();
        const buf = base64ToArrayBuffer(pcm16Base64);
        if (playbackNodeRef.current) {
          playbackNodeRef.current.port.postMessage({ type: "pcm", samples: buf }, [buf]);
          return;
        }
        // Fallback path using scheduled AudioBufferSourceNodes
        const int16 = new Int16Array(buf);
        const audioBuf = ctx.createBuffer(1, int16.length, sampleRateHz);
        const ch = audioBuf.getChannelData(0);
        for (let i = 0; i < int16.length; i++) {
          ch[i] = int16[i]! / 32768;
        }
        const source = ctx.createBufferSource();
        source.buffer = audioBuf;
        source.connect(ctx.destination);
        const startAt = Math.max(ctx.currentTime + 0.02, fallbackNextPlayTimeRef.current);
        source.start(startAt);
        fallbackNextPlayTimeRef.current = startAt + audioBuf.duration;
        setIsAgentSpeaking(true);
        fallbackSourcesRef.current.push(source);
        source.onended = () => {
          fallbackSourcesRef.current = fallbackSourcesRef.current.filter((s) => s !== source);
          if (fallbackSourcesRef.current.length === 0) {
            setIsAgentSpeaking(false);
          }
        };
      } catch {
        // Autoplay restriction before user gesture; text transcript still renders
      }
    },
    [ensureAudioContext]
  );

  const stopMic = useCallback(() => {
    if (captureNodeRef.current) {
      try {
        captureNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      captureNodeRef.current = null;
    }
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.stop();
      }
      micStreamRef.current = null;
    }
    setIsMicActive(false);
    setMicRms(0);
  }, []);

  const disconnect = useCallback(() => {
    stopMic();
    flushPlayback();
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setWsStatus("disconnected");
  }, [flushPlayback, stopMic]);

  const connect = useCallback(
    (params: {
      projectId: string;
      gitRef?: string;
      useCanary?: boolean;
      seatId?: string;
      routingMode?: RoutingMode;
      forceOffline?: boolean;
    }) => {
      disconnect();
      setError(null);
      setMessages([]);
      setDecisions([]);
      setToolTraces([]);
      setTelemetry(null);
      setSessionMeta(null);
      setWsStatus("connecting");

      const url = api.buildVoiceWsUrl(params);
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      ws.onopen = () => {
        setWsStatus("connected");
      };

      ws.onerror = () => {
        setError("WebSocket 连接失败，请确认后端服务 (127.0.0.1:3001) 已启动。");
      };

      ws.onclose = () => {
        setWsStatus("disconnected");
        stopMic();
        flushPlayback();
      };

      ws.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type ?? "");
        const now = new Date().toISOString();

        switch (type) {
          case "session_meta": {
            const meta = msg as unknown as VoiceSessionMeta;
            setSessionMeta(meta);
            setActiveSeatId(meta.activeSeatId);
            activeSeatRef.current = meta.activeSeatId;
            setRoutingModeState(meta.routingMode);
            setMessages((prev) => [
              ...prev,
              {
                id: `sys_${Date.now()}`,
                speaker: "system",
                text: `会话已就绪 · 蓝图版本 ${meta.versionTag}${
                  meta.variant !== "preview_ref"
                    ? ` · 灰度分流: ${meta.variant.toUpperCase()}${
                        typeof meta.bucketPercent === "number" ? ` (bucket ${meta.bucketPercent}%)` : ""
                      }`
                    : " · 预览分支/标签"
                } · 模型 ${meta.model} · 音色 ${meta.voiceName} · 路由 ${meta.decisionDeployment}`,
                timestamp: now
              }
            ]);
            break;
          }

          case "speech_started":
          case "barge_in_ack": {
            flushPlayback();
            if (type === "barge_in_ack") {
              setMessages((prev) => [
                ...prev,
                {
                  id: `barge_${Date.now()}`,
                  speaker: "system",
                  text: "⚡ 已触发 Barge-In 打断：本地播放队列已立即清空，等待客户继续说话。",
                  timestamp: now
                }
              ]);
            }
            break;
          }

          case "user_transcript": {
            const text = String(msg.text ?? "").trim();
            if (!text) break;
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.speaker === "customer" && last.text === text) {
                return prev;
              }
              return [
                ...prev,
                {
                  id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  speaker: "customer",
                  text,
                  timestamp: now
                }
              ];
            });
            break;
          }

          case "decision_evaluated": {
            const trace = msg.trace as RoutingDecisionTrace | undefined;
            if (!trace) break;
            setDecisions((prev) => [...prev, trace]);
            setActiveSeatId(trace.selectedSeatId);
            activeSeatRef.current = trace.selectedSeatId;
            break;
          }

          case "seat_switched": {
            const fromSeatId = String(msg.fromSeatId ?? "");
            const toSeatId = String(msg.toSeatId ?? "");
            const reason = String(msg.reason ?? "");
            setActiveSeatId(toSeatId);
            activeSeatRef.current = toSeatId;
            setMessages((prev) => [
              ...prev,
              {
                id: `sw_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                speaker: "system",
                seatId: toSeatId,
                text: `🔀 坐席热切换：${fromSeatId} → ${toSeatId}（${reason}）`,
                timestamp: now
              }
            ]);
            break;
          }

          case "seat_override_ack": {
            const seatId = String(msg.seatId ?? "");
            setActiveSeatId(seatId);
            activeSeatRef.current = seatId;
            setMessages((prev) => [
              ...prev,
              {
                id: `ov_${Date.now()}`,
                speaker: "system",
                seatId,
                text: `🎛 手动强制切换坐席至 ${seatId}（已下发 session.update 刷新 Prompt 与最小权限 Tools）`,
                timestamp: now
              }
            ]);
            break;
          }

          case "routing_mode_ack": {
            const mode = msg.routingMode as RoutingMode;
            if (mode) setRoutingModeState(mode);
            break;
          }

          case "tool_executed": {
            const trace = msg.trace as ToolCallTrace | undefined;
            if (!trace) break;
            setToolTraces((prev) => [...prev, trace]);
            break;
          }

          case "agent_transcript_delta": {
            const delta = String(msg.delta ?? "");
            if (!delta) break;
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.speaker === "agent" && last.streaming) {
                return [
                  ...prev.slice(0, -1),
                  { ...last, text: last.text + delta, seatId: activeSeatRef.current }
                ];
              }
              return [
                ...prev,
                {
                  id: `agt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  speaker: "agent",
                  text: delta,
                  seatId: activeSeatRef.current,
                  timestamp: now,
                  streaming: true
                }
              ];
            });
            break;
          }

          case "agent_transcript_done": {
            const text = String(msg.text ?? "");
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (last && last.speaker === "agent" && last.streaming) {
                return [
                  ...prev.slice(0, -1),
                  {
                    ...last,
                    text: text || last.text,
                    seatId: activeSeatRef.current,
                    streaming: false
                  }
                ];
              }
              if (!text) return prev;
              return [
                ...prev,
                {
                  id: `agt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  speaker: "agent",
                  text,
                  seatId: activeSeatRef.current,
                  timestamp: now,
                  streaming: false
                }
              ];
            });
            break;
          }

          case "agent_audio_delta": {
            const pcm16Base64 = String(msg.pcm16Base64 ?? "");
            const sr = Number(msg.sampleRateHz ?? 24000);
            void enqueuePcm16Audio(pcm16Base64, sr);
            break;
          }

          case "telemetry": {
            const costObj = (msg.cost ?? {}) as { totalUsd?: number };
            setTelemetry((prev) => ({
              activeSeatId: String(msg.activeSeatId ?? activeSeatRef.current),
              turnCount: Math.max((prev?.turnCount ?? 0) + 1, 1),
              usage: msg.usage as TokenUsageBreakdown,
              agentTotalUsd: Number(costObj.totalUsd ?? 0),
              agentUsdPerMin: Number(msg.usdPerMin ?? 0),
              durationMs: Number(msg.durationMs ?? 0),
              variant: (msg.variant as "stable" | "canary" | "preview_ref") ?? "preview_ref",
              versionTag: String(msg.versionTag ?? ""),
              bucketPercent:
                typeof msg.bucketPercent === "number" ? msg.bucketPercent : undefined
            }));
            break;
          }

          case "error": {
            setError(String(msg.message ?? "Voice session error"));
            break;
          }
        }
      };
    },
    [disconnect, enqueuePcm16Audio, flushPlayback, stopMic]
  );

  const startMic = useCallback(async () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setError("请先建立语音会话连接，再开启麦克风。");
      return;
    }
    try {
      const ctx = await ensureAudioContext();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });
      micStreamRef.current = stream;
      const source = ctx.createMediaStreamSource(stream);
      if (ctx.audioWorklet) {
        const capture = new AudioWorkletNode(ctx, "pcm16-capture-processor", {
          processorOptions: { targetSampleRate: 24000 }
        });
        capture.port.onmessage = (ev) => {
          if (ev.data?.type === "pcm" && ev.data.buffer) {
            setMicRms(Number(ev.data.rms ?? 0));
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(ev.data.buffer);
            }
          }
        };
        source.connect(capture);
        captureNodeRef.current = capture;
        setIsMicActive(true);
        setError(null);
      } else {
        setError("当前浏览器不支持 AudioWorklet 麦克风推流，请使用文字轮次模拟。");
      }
    } catch (err) {
      setError(`麦克风授权失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [ensureAudioContext]);

  const sendText = useCallback(
    async (text: string) => {
      const cleaned = text.trim();
      if (!cleaned || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
      // Unlock AudioContext on user gesture so incoming TTS plays smoothly
      try {
        await ensureAudioContext();
      } catch {
        // ignore
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          speaker: "customer",
          text: cleaned,
          timestamp: new Date().toISOString()
        }
      ]);
      wsRef.current.send(JSON.stringify({ type: "user_text", text: cleaned }));
    },
    [ensureAudioContext]
  );

  const sendBargeIn = useCallback(() => {
    flushPlayback();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "barge_in" }));
    }
  }, [flushPlayback]);

  const forceSeat = useCallback((seatId: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "force_seat", seatId }));
    }
  }, []);

  const setRoutingMode = useCallback((mode: RoutingMode) => {
    setRoutingModeState(mode);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "set_routing_mode", routingMode: mode }));
    }
  }, []);

  useEffect(() => {
    return () => {
      disconnect();
      if (audioCtxRef.current) {
        void audioCtxRef.current.close();
      }
    };
  }, [disconnect]);

  return {
    wsStatus,
    error,
    sessionMeta,
    activeSeatId,
    routingMode,
    messages,
    decisions,
    toolTraces,
    telemetry,
    isMicActive,
    isAgentSpeaking,
    micRms,
    audioMuted,
    setAudioMuted,
    connect,
    disconnect,
    startMic,
    stopMic,
    sendText,
    sendBargeIn,
    forceSeat,
    setRoutingMode
  };
}
