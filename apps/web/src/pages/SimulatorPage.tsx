import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  Bot,
  Coins,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Send,
  User,
  Volume2,
  VolumeX,
  Wrench,
  Zap
} from "lucide-react";
import { useVoiceSession } from "../hooks/useVoiceSession";
import type { Blueprint, CanaryRolloutState, PRRecord, RoutingMode } from "../lib/types";

interface SimulatorPageProps {
  projectId: string | null;
  blueprint: Blueprint | null;
  prs: PRRecord[];
  canaryState: CanaryRolloutState | null;
  initialGitRef?: string;
  onTelemetryRefresh?: () => void;
}

const QUICK_PROMPTS = [
  "你好，我想了解一下星辰S7的价格，顺便预约明天下午门店试驾",
  "嗯嗯，好的",
  "对了，我之前买的车最近方向盘有异响，买了一年半，保修怎么算？",
  "我手机号码是 13800138000，帮我查下保修资格",
  "你们保修到底包不包电池？拖了这么久我要投诉，马上转人工主管！"
];

export function SimulatorPage({
  projectId,
  blueprint,
  prs,
  canaryState,
  initialGitRef,
  onTelemetryRefresh
}: SimulatorPageProps) {
  const voice = useVoiceSession();
  const [targetMode, setTargetMode] = useState<string>(initialGitRef || "main");
  const [selectedRoutingMode, setSelectedRoutingMode] = useState<RoutingMode>("pre_turn_gate");
  const [forceOffline, setForceOffline] = useState<boolean>(true);
  const [inputText, setInputText] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialGitRef) {
      setTargetMode(initialGitRef);
    }
  }, [initialGitRef]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [voice.messages]);

  // Refresh canary live metrics when session disconnects
  useEffect(() => {
    if (
      voice.wsStatus === "disconnected" &&
      voice.telemetry?.variant &&
      voice.telemetry.variant !== "preview_ref"
    ) {
      onTelemetryRefresh?.();
    }
  }, [voice.wsStatus, voice.telemetry?.variant, onTelemetryRefresh]);

  if (!projectId || !blueprint) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-12 text-center text-sm text-slate-400">
        请先在「01 项目接入向导」加载演示项目或上传通话样本。
      </div>
    );
  }

  const handleConnect = () => {
    const useCanary = targetMode === "__canary__";
    voice.connect({
      projectId,
      gitRef: useCanary ? undefined : targetMode,
      useCanary,
      routingMode: selectedRoutingMode,
      forceOffline
    });
  };

  const handleSendText = async (e: FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;
    const msg = inputText;
    setInputText("");
    await voice.sendText(msg);
  };

  const latestDecision = voice.decisions[voice.decisions.length - 1] ?? null;
  const seats = voice.sessionMeta?.seats ?? blueprint.seats;
  const activeSeatObj = seats.find((s) => s.id === voice.activeSeatId);

  return (
    <div className="space-y-4">
      {/* Control Strip */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[10px] text-slate-500 mb-0.5">加载版本 / 灰度流量</label>
            <select
              value={targetMode}
              onChange={(e) => setTargetMode(e.target.value)}
              disabled={voice.wsStatus === "connected"}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white disabled:opacity-60"
            >
              <option value="main">main (当前主分支 {blueprint.version})</option>
              <option value="__canary__">
                ⚖️ Canary 灰度分流 ({canaryState?.canaryWeightPercent ?? 0}% Canary /{" "}
                {100 - (canaryState?.canaryWeightPercent ?? 0)}% Stable)
              </option>
              {prs.map((pr) => (
                <option key={pr.prId} value={pr.sourceBranch}>
                  PR #{pr.number} [{pr.status}] {pr.title.slice(0, 32)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-slate-500 mb-0.5">Decision-1 路由模式</label>
            <select
              value={voice.wsStatus === "connected" ? voice.routingMode : selectedRoutingMode}
              onChange={(e) => {
                const mode = e.target.value as RoutingMode;
                setSelectedRoutingMode(mode);
                if (voice.wsStatus === "connected") {
                  voice.setRoutingMode(mode);
                }
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
            >
              <option value="pre_turn_gate">pre_turn_gate (轮次前门控)</option>
              <option value="async_next_turn">async_next_turn (异步下轮)</option>
            </select>
          </div>

          <label className="flex items-center gap-1.5 text-xs text-slate-300 pt-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={forceOffline}
              onChange={(e) => setForceOffline(e.target.checked)}
              disabled={voice.wsStatus === "connected"}
              className="accent-cyan-500"
            />
            离线高保真仿真 (免云端计费)
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {voice.wsStatus !== "connected" ? (
            <button
              onClick={handleConnect}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition shadow-lg shadow-emerald-950/40"
            >
              <PhoneCall className="h-4 w-4" />
              {voice.wsStatus === "connecting" ? "正在建立会话..." : "拨通模拟通话"}
            </button>
          ) : (
            <>
              <button
                onClick={voice.isMicActive ? voice.stopMic : voice.startMic}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                  voice.isMicActive
                    ? "bg-rose-600 text-white hover:bg-rose-500"
                    : "border border-cyan-500/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25"
                }`}
              >
                {voice.isMicActive ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                {voice.isMicActive ? "关闭麦克风" : "开启麦克风 (24kHz)"}
              </button>

              <button
                onClick={voice.sendBargeIn}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition"
                title="立即清空本地 24kHz 播放队列并向 Voice Live 发送 response.cancel"
              >
                <Zap className="h-3.5 w-3.5" />
                Barge-In 打断
              </button>

              <button
                onClick={() => voice.setAudioMuted(!voice.audioMuted)}
                className="rounded-xl border border-slate-700 bg-slate-800 p-2 text-slate-300 hover:text-white"
                title={voice.audioMuted ? "取消静音" : "静音播放"}
              >
                {voice.audioMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>

              <button
                onClick={voice.disconnect}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600/90 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition"
              >
                <PhoneOff className="h-4 w-4" />
                挂断
              </button>
            </>
          )}
        </div>
      </div>

      {voice.error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {voice.error}
        </div>
      )}

      {/* Main Split View */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left 8 cols: Live Dialogue & Quick Prompts */}
        <div className="xl:col-span-8 rounded-2xl border border-slate-800 bg-slate-900/80 flex flex-col h-[640px]">
          {/* Active Seat Banner */}
          <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-950/60 rounded-t-2xl">
            <div className="flex items-center gap-2.5">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  voice.wsStatus === "connected" ? "bg-emerald-400 animate-pulse" : "bg-slate-600"
                }`}
              />
              <span className="text-xs font-semibold text-white">
                当前激活坐席：
                <span className="ml-1 text-cyan-300">
                  {activeSeatObj ? `${activeSeatObj.name} (${activeSeatObj.id})` : "未连接"}
                </span>
              </span>
              {voice.isAgentSpeaking && (
                <span className="rounded-full bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] text-emerald-300 animate-pulse">
                  播报中 (Xiaoke HDFlash 24kHz)
                </span>
              )}
              {voice.sessionMeta && voice.sessionMeta.variant !== "preview_ref" && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                    voice.sessionMeta.variant === "canary"
                      ? "bg-amber-500/20 border-amber-500/40 text-amber-300"
                      : "bg-blue-500/20 border-blue-500/40 text-blue-300"
                  }`}
                >
                  {voice.sessionMeta.variant.toUpperCase()} · {voice.sessionMeta.versionTag}
                </span>
              )}
            </div>

            {voice.wsStatus === "connected" && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-500">手动覆盖坐席:</span>
                <select
                  value={voice.activeSeatId}
                  onChange={(e) => voice.forceSeat(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                >
                  {seats.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.id})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
            {voice.messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-6 space-y-2">
                <Bot className="h-10 w-10 text-cyan-500/50" />
                <div className="text-sm font-medium text-slate-300">
                  点击右上角「拨通模拟通话」体验多坐席实时热切换
                </div>
                <p className="text-xs text-slate-500 max-w-md">
                  支持麦克风 24kHz PCM16 全双工语音输入，或直接点击下方预设话术测试跨坐席跳转（迎宾分流 → 售前试驾 → 售后保修 → 投诉升级）、短语防抖与工具调用。
                </p>
              </div>
            ) : (
              voice.messages.map((m) => {
                if (m.speaker === "system") {
                  return (
                    <div
                      key={m.id}
                      className="rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-1.5 text-[11px] text-slate-400 text-center"
                    >
                      {m.text}
                    </div>
                  );
                }
                const isUser = m.speaker === "customer";
                return (
                  <div
                    key={m.id}
                    className={`flex gap-2.5 ${isUser ? "justify-end" : "justify-start"}`}
                  >
                    {!isUser && (
                      <div className="h-7 w-7 shrink-0 rounded-full bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-300">
                        <Bot className="h-4 w-4" />
                      </div>
                    )}
                    <div
                      className={`max-w-[78%] rounded-2xl px-4 py-2.5 text-xs leading-relaxed ${
                        isUser
                          ? "bg-blue-600 text-white rounded-br-sm"
                          : "bg-slate-800/90 border border-slate-700/80 text-slate-100 rounded-bl-sm"
                      }`}
                    >
                      {!isUser && m.seatId && (
                        <div className="mb-1 flex items-center gap-1.5 text-[10px] font-mono text-cyan-300">
                          <span>坐席: {m.seatId}</span>
                        </div>
                      )}
                      <div>{m.text}</div>
                    </div>
                    {isUser && (
                      <div className="h-7 w-7 shrink-0 rounded-full bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-300">
                        <User className="h-4 w-4" />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Quick test utterance chips */}
          <div className="px-4 py-2 border-t border-slate-800/80 bg-slate-950/50 flex items-center gap-1.5 overflow-x-auto">
            <span className="text-[10px] text-slate-500 shrink-0">快捷测试话术:</span>
            {QUICK_PROMPTS.map((q, idx) => (
              <button
                key={idx}
                type="button"
                disabled={voice.wsStatus !== "connected"}
                onClick={() => void voice.sendText(q)}
                className="shrink-0 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:border-cyan-500/60 hover:text-white transition disabled:opacity-40"
              >
                {q.slice(0, 22)}
                {q.length > 22 ? "…" : ""}
              </button>
            ))}
          </div>

          {/* Text Input Bar */}
          <form
            onSubmit={handleSendText}
            className="p-3 border-t border-slate-800 flex items-center gap-2 bg-slate-950/80 rounded-b-2xl"
          >
            {voice.isMicActive && (
              <div className="flex items-center gap-1.5 px-2 text-[11px] text-rose-300 shrink-0">
                <span className="h-2 w-2 rounded-full bg-rose-500 animate-ping" />
                RMS {Math.round(voice.micRms)}
              </div>
            )}
            <input
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              disabled={voice.wsStatus !== "connected"}
              placeholder={
                voice.wsStatus === "connected"
                  ? "输入客户话术模拟通话轮次（回车发送）..."
                  : "请先点击「拨通模拟通话」..."
              }
              className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={voice.wsStatus !== "connected" || !inputText.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 transition disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              发送
            </button>
          </form>
        </div>

        {/* Right 4 cols: Decision-1 Probabilities + Tools + 6-Category USD/min */}
        <div className="xl:col-span-4 space-y-4">
          {/* Decision-1 Live Router Card */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <Activity className="h-4 w-4 text-violet-400" />
                Microsoft-Decision-1 实时坐席概率
              </div>
              {latestDecision && (
                <span className="font-mono text-[11px] text-violet-300">
                  {latestDecision.latencyMs.toFixed(0)} ms
                </span>
              )}
            </div>

            {latestDecision ? (
              <div className="space-y-2">
                {Object.entries(latestDecision.probabilities)
                  .sort(([, a], [, b]) => b - a)
                  .map(([seatId, prob]) => {
                    const isSelected = seatId === latestDecision.selectedSeatId;
                    return (
                      <div key={seatId} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span
                            className={`font-mono ${
                              isSelected ? "text-cyan-300 font-semibold" : "text-slate-400"
                            }`}
                          >
                            {seatId}
                            {isSelected ? " ★" : ""}
                          </span>
                          <span className="font-mono text-slate-300">
                            {(prob * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-950 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              isSelected ? "bg-cyan-500" : "bg-slate-600"
                            }`}
                            style={{ width: `${Math.max(2, Math.min(100, prob * 100))}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                <div className="rounded-lg bg-slate-950/90 border border-slate-800 p-2.5 text-[11px] text-slate-400 space-y-1">
                  <div>
                    判定结果:{" "}
                    <span className="text-white font-medium">
                      {latestDecision.switched
                        ? `切换 ${latestDecision.previousSeatId} → ${latestDecision.selectedSeatId}`
                        : `保持 ${latestDecision.selectedSeatId}`}
                    </span>
                  </div>
                  <div className="text-slate-500">
                    门控概率 {(latestDecision.shouldSwitchProb * 100).toFixed(0)}% · 升级风险{" "}
                    {(latestDecision.escalationProb * 100).toFixed(0)}% · {latestDecision.reason}
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-slate-950/60 p-4 text-center text-[11px] text-slate-500">
                发送一轮客户话术后，将在此展示每个坐席的实时决策概率分布、滞后边际与路由延迟。
              </div>
            )}
          </div>

          {/* 6-Category Token & USD/min Telemetry */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <Coins className="h-4 w-4 text-emerald-400" />
                实时 6 分类用量 & USD/min 计费
              </div>
              <span className="font-mono text-xs font-bold text-emerald-300">
                ${(voice.telemetry?.agentUsdPerMin ?? 0).toFixed(4)} / min
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-lg bg-slate-950 border border-slate-800 p-2">
                <div className="text-slate-500">Agent 累计费用</div>
                <div className="font-mono text-sm font-bold text-white mt-0.5">
                  ${(voice.telemetry?.agentTotalUsd ?? 0).toFixed(5)}
                </div>
              </div>
              <div className="rounded-lg bg-slate-950 border border-slate-800 p-2">
                <div className="text-slate-500">会话轮次 / 时长</div>
                <div className="font-mono text-sm font-bold text-cyan-300 mt-0.5">
                  {voice.telemetry?.turnCount ?? 0} 轮 ·{" "}
                  {((voice.telemetry?.durationMs ?? 0) / 1000).toFixed(1)}s
                </div>
              </div>
            </div>

            {voice.telemetry && (
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] font-mono text-slate-400 pt-1 border-t border-slate-800">
                <div>Audio In: {voice.telemetry.usage.audioInput}</div>
                <div>Cached Audio: {voice.telemetry.usage.cachedAudioInput}</div>
                <div>Text In: {voice.telemetry.usage.textInput}</div>
                <div>Cached Text: {voice.telemetry.usage.cachedTextInput}</div>
                <div>Audio Out: {voice.telemetry.usage.audioOutput}</div>
                <div>Text Out: {voice.telemetry.usage.textOutput}</div>
              </div>
            )}
          </div>

          {/* Tool Execution Inspector */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-2.5 max-h-60 overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <Wrench className="h-4 w-4 text-cyan-400" />
                实时工具调用追踪 ({voice.toolTraces.length})
              </div>
            </div>
            {voice.toolTraces.length === 0 ? (
              <div className="text-[11px] text-slate-500 py-2">暂无工具调用记录</div>
            ) : (
              voice.toolTraces.map((tc) => (
                <div
                  key={tc.callId}
                  className={`rounded-lg border p-2.5 text-[11px] space-y-1 ${
                    tc.allowed
                      ? "border-slate-800 bg-slate-950"
                      : "border-rose-500/40 bg-rose-500/10"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-violet-300">{tc.toolName}</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded ${
                        tc.allowed
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/20 text-rose-300"
                      }`}
                    >
                      {tc.allowed ? `已授权 · ${tc.seatId}` : `越权拦截 · ${tc.seatId}`}
                    </span>
                  </div>
                  <pre className="text-[10px] text-slate-400 overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify({ args: tc.arguments, result: tc.result }, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
