import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  GitPullRequest,
  Play,
  Save,
  ShieldAlert,
  Sliders,
  Wrench
} from "lucide-react";
import { api } from "../lib/api";
import type { Blueprint, RoutingMode, SeatSpec, SpoilerCheckReport } from "../lib/types";

interface BlueprintStudioPageProps {
  projectId: string | null;
  blueprint: Blueprint | null;
  spoilerCheck: SpoilerCheckReport | null;
  onBlueprintUpdated: () => Promise<void>;
  onOpenSimulator: (gitRef?: string) => void;
  onOpenPRs: () => void;
}

export function BlueprintStudioPage({
  projectId,
  blueprint,
  spoilerCheck,
  onBlueprintUpdated,
  onOpenSimulator,
  onOpenPRs
}: BlueprintStudioPageProps) {
  const [draft, setDraft] = useState<Blueprint | null>(null);
  const [selectedSeatId, setSelectedSeatId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [prTitle, setPrTitle] = useState("");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (blueprint) {
      setDraft(structuredClone(blueprint));
      setSelectedSeatId((prev) =>
        blueprint.seats.some((s) => s.id === prev) ? prev : (blueprint.seats[0]?.id ?? "")
      );
      setDirty(false);
    } else {
      setDraft(null);
      setSelectedSeatId("");
    }
  }, [blueprint]);

  if (!projectId || !draft) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-12 text-center text-sm text-slate-400">
        请先在「01 项目接入向导」加载演示项目或上传通话样本。
      </div>
    );
  }

  const activeSeat = draft.seats.find((s) => s.id === selectedSeatId) ?? draft.seats[0];

  const updateSeat = (seatId: string, updater: (s: SeatSpec) => SeatSpec) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        seats: prev.seats.map((s) => (s.id === seatId ? updater(s) : s))
      };
    });
    setDirty(true);
  };

  const toggleSeatTool = (seatId: string, toolName: string) => {
    updateSeat(seatId, (s) => {
      const has = s.toolNames.includes(toolName);
      return {
        ...s,
        toolNames: has ? s.toolNames.filter((t) => t !== toolName) : [...s.toolNames, toolName]
      };
    });
  };

  const toggleTransition = (seatId: string, targetId: string) => {
    updateSeat(seatId, (s) => {
      const has = s.allowedTransitions.includes(targetId);
      return {
        ...s,
        allowedTransitions: has
          ? s.allowedTransitions.filter((x) => x !== targetId)
          : [...s.allowedTransitions, targetId]
      };
    });
  };

  const handleSave = async (createPR: boolean) => {
    if (!draft) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await api.saveBlueprint(projectId, {
        blueprint: draft,
        createPR,
        prTitle: createPR ? prTitle.trim() || `蓝图工作室人工优化 (${activeSeat?.id ?? "all"})` : undefined,
        actor: "WebUI 架构师"
      });
      await onBlueprintUpdated();
      setDirty(false);
      if (createPR && res.pr) {
        setPrTitle("");
        setStatusMsg({
          type: "ok",
          text: `已创建待审阅 Git PR #${res.pr.number} (${res.pr.prId})，可在「05 递归自改进与灰度上线」对比 Diff 并确认合并。`
        });
      } else {
        setStatusMsg({
          type: "ok",
          text: `已直接提交至 main 分支并注册版本 ${res.versionTag}（Spoiler Check 通过）。`
        });
      }
    } catch (err) {
      setStatusMsg({
        type: "err",
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 px-5 py-4">
        <div>
          <h1 className="text-lg font-bold text-white flex items-center gap-2">
            坐席蓝图工作室
            <span className="rounded-full bg-slate-800 px-2.5 py-0.5 font-mono text-xs text-cyan-300">
              {draft.version}
            </span>
            {dirty && (
              <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[11px] text-amber-300">
                有未保存修改
              </span>
            )}
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            管理多坐席划分、Microsoft-Decision-1 路由阈值、4 段式非脚本化 Prompt 与最小权限 Tool 绑定
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={prTitle}
            onChange={(e) => setPrTitle(e.target.value)}
            placeholder="可选 PR 标题..."
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-cyan-500 focus:outline-none w-44"
          />
          <button
            onClick={() => handleSave(true)}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/50 bg-violet-600/20 px-3.5 py-2 text-xs font-semibold text-violet-200 hover:bg-violet-600/30 transition disabled:opacity-50"
          >
            <GitPullRequest className="h-3.5 w-3.5" />
            提交为 Git PR
          </button>
          <button
            onClick={() => handleSave(false)}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-cyan-500 transition disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            保存到 main
          </button>
          <button
            onClick={() => onOpenSimulator("main")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition"
          >
            <Play className="h-3.5 w-3.5" />
            试驾此蓝图
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            statusMsg.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-rose-500/40 bg-rose-500/10 text-rose-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {statusMsg.type === "ok" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-rose-400" />
            )}
            <span>{statusMsg.text}</span>
          </div>
          {statusMsg.type === "ok" && statusMsg.text.includes("PR") && (
            <button
              onClick={onOpenPRs}
              className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
            >
              前往审阅 PR
            </button>
          )}
        </div>
      )}

      {/* Spoiler check status */}
      {spoilerCheck && !spoilerCheck.passed && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200 space-y-1.5">
          <div className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            防剧透检查提醒：检测到 {spoilerCheck.violations.length} 处测试字面量泄露（保存时会被拦截）
          </div>
          <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
            {spoilerCheck.violations.map((v, i) => (
              <li key={i}>
                [{v.seatId}] {v.detail}
                {v.matchedText ? (
                  <>
                    : <code className="text-amber-100">{v.matchedText}</code>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Seat Topology Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {draft.seats.map((seat) => {
          const selected = seat.id === activeSeat?.id;
          return (
            <button
              key={seat.id}
              onClick={() => setSelectedSeatId(seat.id)}
              className={`rounded-2xl border p-4 text-left transition space-y-2 ${
                selected
                  ? "border-cyan-500 bg-cyan-500/10 shadow-md shadow-cyan-950/40"
                  : "border-slate-800 bg-slate-900/70 hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-white truncate">{seat.name}</span>
                {seat.id === draft.defaultSeatId && (
                  <span className="rounded-full bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                    默认入口
                  </span>
                )}
              </div>
              <div className="font-mono text-[11px] text-slate-500">{seat.id}</div>
              <p className="text-xs text-slate-400 line-clamp-2">{seat.description}</p>
              <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 text-[11px]">
                <span className="text-violet-300">{seat.toolNames.length} 个授权工具</span>
                <span className="text-slate-400 flex items-center gap-1">
                  <ArrowRightLeft className="h-3 w-3" />
                  可转 {seat.allowedTransitions.length} 席
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Main Editor + Global Voice Live & Decision-1 Config */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Left 2 cols: Selected Seat Prompt & Criteria */}
        {activeSeat && (
          <div className="xl:col-span-2 space-y-5">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-white">
                    坐席 Prompt 编辑器 · {activeSeat.name} ({activeSeat.id})
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    遵循 4 段式非脚本化规范：【身份与背景】【当前坐席职责与边界】【可用工具】【对话准则】，严禁写死 if/else 对话分支与测试字面量
                  </p>
                </div>
                <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-[11px] text-emerald-300">
                  {activeSeat.promptMarkdown.length} 字符
                </span>
              </div>

              <textarea
                rows={15}
                value={activeSeat.promptMarkdown}
                onChange={(e) =>
                  updateSeat(activeSeat.id, (s) => ({ ...s, promptMarkdown: e.target.value }))
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 focus:border-cyan-500 focus:outline-none"
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Microsoft-Decision-1 坐席判定准则 (decisionCriteria)
                  </label>
                  <textarea
                    rows={4}
                    value={activeSeat.decisionCriteria}
                    onChange={(e) =>
                      updateSeat(activeSeat.id, (s) => ({ ...s, decisionCriteria: e.target.value }))
                    }
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      路由意图触发词（逗号分隔）
                    </label>
                    <input
                      value={activeSeat.keywords.join(", ")}
                      onChange={(e) =>
                        updateSeat(activeSeat.id, (s) => ({
                          ...s,
                          keywords: e.target.value
                            .split(/[,，]/)
                            .map((x) => x.trim())
                            .filter(Boolean)
                        }))
                      }
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      允许切换至的目标坐席 (allowedTransitions)
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {draft.seats
                        .filter((s) => s.id !== activeSeat.id)
                        .map((target) => {
                          const enabled = activeSeat.allowedTransitions.includes(target.id);
                          return (
                            <button
                              key={target.id}
                              type="button"
                              onClick={() => toggleTransition(activeSeat.id, target.id)}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                                enabled
                                  ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-200"
                                  : "border-slate-800 bg-slate-950 text-slate-500 hover:text-slate-300"
                              }`}
                            >
                              {enabled ? "✓ " : "+ "}
                              {target.name}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Least-Privilege Tool Matrix */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Wrench className="h-4 w-4 text-violet-400" />
                <h2 className="text-sm font-bold text-white">
                  最小权限 Tools 绑定矩阵（当前坐席：{activeSeat.name}）
                </h2>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {draft.tools.map((tool) => {
                  const assigned = activeSeat.toolNames.includes(tool.name);
                  return (
                    <label
                      key={tool.name}
                      className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer transition ${
                        assigned
                          ? "border-violet-500/50 bg-violet-500/10"
                          : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={assigned}
                        onChange={() => toggleSeatTool(activeSeat.id, tool.name)}
                        className="mt-1 accent-violet-500"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-white truncate">
                            {tool.name}
                          </span>
                          {tool.sensitivity === "read" && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                              只读
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-400 line-clamp-2">
                          {tool.description}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Right col: Voice Live & Decision-1 Config */}
        <div className="space-y-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-cyan-400" />
              <h2 className="text-sm font-bold text-white">Microsoft-Decision-1 路由策略</h2>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Decision 模型部署名</label>
                <input
                  value={draft.routerConfig.deployment}
                  onChange={(e) => {
                    setDraft({
                      ...draft,
                      routerConfig: { ...draft.routerConfig, deployment: e.target.value }
                    });
                    setDirty(true);
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-violet-300"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1">坐席热切换时机 (routingMode)</label>
                <select
                  value={draft.voiceConfig.routingMode}
                  onChange={(e) => {
                    setDraft({
                      ...draft,
                      voiceConfig: {
                        ...draft.voiceConfig,
                        routingMode: e.target.value as RoutingMode
                      }
                    });
                    setDirty(true);
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-white"
                >
                  <option value="pre_turn_gate">pre_turn_gate（轮次前门控，最精准防串台）</option>
                  <option value="async_next_turn">async_next_turn（异步切换，最低首字延迟）</option>
                </select>
              </div>

              <div>
                <div className="flex justify-between text-slate-400 mb-1">
                  <span>切换置信度阈值 (switchThreshold)</span>
                  <span className="font-mono text-cyan-300">
                    {draft.routerConfig.switchThreshold.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.35}
                  max={0.95}
                  step={0.01}
                  value={draft.routerConfig.switchThreshold}
                  onChange={(e) => {
                    setDraft({
                      ...draft,
                      routerConfig: {
                        ...draft.routerConfig,
                        switchThreshold: Number(e.target.value)
                      }
                    });
                    setDirty(true);
                  }}
                  className="w-full accent-cyan-500"
                />
              </div>

              <div>
                <div className="flex justify-between text-slate-400 mb-1">
                  <span>防抖滞后边际 (switchMargin)</span>
                  <span className="font-mono text-cyan-300">
                    {draft.routerConfig.switchMargin.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.02}
                  max={0.4}
                  step={0.01}
                  value={draft.routerConfig.switchMargin}
                  onChange={(e) => {
                    setDraft({
                      ...draft,
                      routerConfig: {
                        ...draft.routerConfig,
                        switchMargin: Number(e.target.value)
                      }
                    });
                    setDirty(true);
                  }}
                  className="w-full accent-cyan-500"
                />
              </div>

              <div>
                <div className="flex justify-between text-slate-400 mb-1">
                  <span>切换门控阈值 (switchGateThreshold)</span>
                  <span className="font-mono text-cyan-300">
                    {draft.routerConfig.switchGateThreshold.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.3}
                  max={0.95}
                  step={0.01}
                  value={draft.routerConfig.switchGateThreshold}
                  onChange={(e) => {
                    setDraft({
                      ...draft,
                      routerConfig: {
                        ...draft.routerConfig,
                        switchGateThreshold: Number(e.target.value)
                      }
                    });
                    setDirty(true);
                  }}
                  className="w-full accent-cyan-500"
                />
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-3 text-xs">
            <h2 className="text-sm font-bold text-white">Azure Voice Live 实时语音配置</h2>
            <div>
              <label className="block text-slate-400 mb-1">Realtime 模型</label>
              <input
                value={draft.voiceConfig.model}
                onChange={(e) => {
                  setDraft({ ...draft, voiceConfig: { ...draft.voiceConfig, model: e.target.value } });
                  setDirty(true);
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-cyan-300"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">HDFlash TTS 音色</label>
              <input
                value={draft.voiceConfig.voiceName}
                onChange={(e) => {
                  setDraft({
                    ...draft,
                    voiceConfig: { ...draft.voiceConfig, voiceName: e.target.value }
                  });
                  setDirty(true);
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-emerald-300"
              />
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="rounded-lg bg-slate-950 p-2.5 border border-slate-800">
                <div className="text-[10px] text-slate-500">VAD 类型</div>
                <div className="font-mono text-slate-200 mt-0.5">{draft.voiceConfig.vadType}</div>
              </div>
              <div className="rounded-lg bg-slate-950 p-2.5 border border-slate-800">
                <div className="text-[10px] text-slate-500">静音阈值 / API</div>
                <div className="font-mono text-slate-200 mt-0.5">
                  {draft.voiceConfig.silenceDurationMs}ms · 24kHz PCM16
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
