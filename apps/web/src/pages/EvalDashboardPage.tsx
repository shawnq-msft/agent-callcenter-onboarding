import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Headphones,
  Play,
  ShieldCheck,
  Volume2,
  XCircle
} from "lucide-react";
import { Modal } from "../components/Modal";
import { api, toRelativeEvalArtifactPath } from "../lib/api";
import type {
  Blueprint,
  EvalCaseResult,
  EvalMode,
  EvalRunSummary,
  PRRecord,
  PreflightEstimate
} from "../lib/types";

interface EvalDashboardPageProps {
  projectId: string | null;
  blueprint: Blueprint | null;
  prs: PRRecord[];
  runs: EvalRunSummary[];
  onRunsChanged: () => Promise<void>;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function EvalDashboardPage({
  projectId,
  blueprint,
  prs,
  runs,
  onRunsChanged
}: EvalDashboardPageProps) {
  const [gitRef, setGitRef] = useState("main");
  const [mode, setMode] = useState<EvalMode>("dual-voicelive");
  const [splitFilter, setSplitFilter] = useState<"all" | "optimize" | "guard">("all");
  const [repeats, setRepeats] = useState(1);
  const [postProcessAudio, setPostProcessAudio] = useState(true);
  const [snrDb, setSnrDb] = useState(18);
  const [forceOffline, setForceOffline] = useState(true);

  const [estimate, setEstimate] = useState<PreflightEstimate | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [selectedCase, setSelectedCase] = useState<EvalCaseResult | null>(null);

  useEffect(() => {
    if (runs.length > 0 && !runs.some((r) => r.runId === selectedRunId)) {
      setSelectedRunId(runs[0]!.runId);
      setSelectedCase(runs[0]!.results[0] ?? null);
    } else if (runs.length === 0) {
      setSelectedRunId("");
      setSelectedCase(null);
    }
  }, [runs, selectedRunId]);

  if (!projectId || !blueprint) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-12 text-center text-sm text-slate-400">
        请先在「01 项目接入向导」加载演示项目或上传通话样本。
      </div>
    );
  }

  const activeRun = runs.find((r) => r.runId === selectedRunId) ?? runs[0] ?? null;

  const handleRequestEstimate = async () => {
    setEstimating(true);
    setError(null);
    try {
      const res = await api.estimateEval(projectId, {
        gitRef,
        mode,
        repeats,
        splitFilter
      });
      setEstimate(res.estimate);
      setConfirmOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setEstimating(false);
    }
  };

  const handleConfirmRun = async () => {
    setConfirmOpen(false);
    setRunning(true);
    setError(null);
    try {
      const res = await api.runEval(projectId, {
        gitRef,
        mode,
        repeats,
        splitFilter,
        forceOffline,
        postProcessAudio,
        postProcessSnrDb: snrDb
      });
      await onRunsChanged();
      setSelectedRunId(res.summary.runId);
      setSelectedCase(res.summary.results[0] ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const seatIds = blueprint.seats.map((s) => s.id);

  return (
    <div className="space-y-5">
      {/* Launcher */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-white">集内测试与音频质检看板</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              支持 3 种评测模式（双 Voice Live 模拟 / Decision-1 路由速测 / 真人录音回放）、6 分类 USD/min 精确计费、双声道重叠 QA 与 16kHz 电话质检监听
            </p>
          </div>
          <button
            onClick={handleRequestEstimate}
            disabled={estimating || running}
            className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-cyan-500 transition disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {running
              ? "正在执行集内测试与音频后处理..."
              : estimating
                ? "正在核算费用预估..."
                : "发起集内测试（含费用预估确认）"}
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 text-xs">
          <div>
            <label className="block text-[10px] text-slate-500 mb-1">测试目标 Git Ref</label>
            <select
              value={gitRef}
              onChange={(e) => setGitRef(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              <option value="main">main ({blueprint.version})</option>
              {prs.map((pr) => (
                <option key={pr.prId} value={pr.sourceBranch}>
                  PR #{pr.number} ({pr.status})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-slate-500 mb-1">评测模式</label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as EvalMode)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              <option value="dual-voicelive">dual-voicelive（双会话模拟）</option>
              <option value="routing-eval">routing-eval（路由速测）</option>
              <option value="human-recording">human-recording（真人录音）</option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-slate-500 mb-1">分层用例集</label>
            <select
              value={splitFilter}
              onChange={(e) => setSplitFilter(e.target.value as "all" | "optimize" | "guard")}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              <option value="all">全部 ({blueprint.evalCases.length})</option>
              <option value="optimize">
                optimize 训练集 ({blueprint.evalCases.filter((c) => c.split === "optimize").length})
              </option>
              <option value="guard">
                guard 保留防过拟合 ({blueprint.evalCases.filter((c) => c.split === "guard").length})
              </option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-slate-500 mb-1">重复次数 (Repeats)</label>
            <select
              value={repeats}
              onChange={(e) => setRepeats(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              <option value={1}>1 次（快速回归）</option>
              <option value={3}>3 次（Benchmark 标准）</option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] text-slate-500 mb-1">16kHz 电话后处理 SNR</label>
            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                checked={postProcessAudio}
                onChange={(e) => setPostProcessAudio(e.target.checked)}
                className="accent-cyan-500"
              />
              <input
                type="number"
                min={6}
                max={30}
                value={snrDb}
                onChange={(e) => setSnrDb(Number(e.target.value))}
                disabled={!postProcessAudio}
                className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white disabled:opacity-40"
              />
              <span className="text-slate-400">dB</span>
            </div>
          </div>

          <div className="flex items-end pb-1">
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={forceOffline}
                onChange={(e) => setForceOffline(e.target.checked)}
                className="accent-cyan-500"
              />
              离线仿真 (Offline)
            </label>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Run selector + Scorecard */}
      {activeRun ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">查看历史评测批次:</span>
              <select
                value={activeRun.runId}
                onChange={(e) => {
                  const next = runs.find((r) => r.runId === e.target.value);
                  setSelectedRunId(e.target.value);
                  setSelectedCase(next?.results[0] ?? null);
                }}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white"
              >
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.runId} · {r.blueprintRef} · {r.mode} · Pass {pct(r.passRate)}
                  </option>
                ))}
              </select>
            </div>
            <a
              href={api.getEvalCsvUrl(projectId, activeRun.runId)}
              download={`${activeRun.runId}-results.csv`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
            >
              <Download className="h-3.5 w-3.5" />
              导出 UTF-8 BOM results.csv
            </a>
          </div>

          {/* KPI Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-[11px] text-slate-400">总体通过率</div>
              <div className="mt-1 text-2xl font-bold text-white">{pct(activeRun.passRate)}</div>
              <div className="mt-1 text-[11px] text-slate-500">
                {activeRun.passedCases}/{activeRun.totalCases} · opt {pct(activeRun.optimizePassRate)} /
                guard {pct(activeRun.guardPassRate)}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-[11px] text-slate-400">Decision-1 路由准确</div>
              <div className="mt-1 text-2xl font-bold text-violet-300">
                {pct(activeRun.routingAccuracy)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                P50 {activeRun.decisionLatencyP50Ms.toFixed(0)}ms · P95{" "}
                {activeRun.decisionLatencyP95Ms.toFixed(0)}ms
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-[11px] text-slate-400">最小权限 Tool 准确</div>
              <div className="mt-1 text-2xl font-bold text-cyan-300">
                {pct(activeRun.toolAccuracy)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                质量综合分 {pct(activeRun.qualityScore)}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-[11px] text-slate-400">硬业务护栏通过率</div>
              <div className="mt-1 text-2xl font-bold text-emerald-300">
                {pct(activeRun.guardrailPassRate)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">否定语境安全校验</div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-[11px] text-slate-400">Agent 加权 USD/min</div>
              <div className="mt-1 text-2xl font-bold text-amber-300 font-mono">
                ${activeRun.agentWeightedUsdPerMin.toFixed(4)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 font-mono">
                中位 ${activeRun.agentMedianUsdPerMin.toFixed(4)} · 总 ${activeRun.agentTotalUsd.toFixed(4)}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-[11px] text-slate-400">立体声重叠 QA</div>
              <div className="mt-1 text-2xl font-bold text-emerald-300">
                {activeRun.overlapFailureCount === 0
                  ? "0 异常"
                  : `${activeRun.overlapFailureCount} 异常`}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Simulator 另计 ${activeRun.simulatorTotalUsd.toFixed(4)}
              </div>
            </div>
          </div>

          {/* 6-Category Cost Share + Confusion Matrix */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3">
              <div className="text-xs font-bold text-white">
                6 分类 Token 计费占比（仅统计被测 Agent，不含 Simulator）
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                {Object.entries(activeRun.costShareByCategory).map(([cat, share]) => (
                  <div
                    key={cat}
                    className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-1"
                  >
                    <div className="text-slate-400 font-mono text-[10px]">{cat}</div>
                    <div className="text-sm font-bold text-cyan-300 font-mono">
                      {(share * 100).toFixed(1)}%
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3 overflow-x-auto">
              <div className="text-xs font-bold text-white">
                坐席混淆矩阵 (Expected Row × Predicted Col)
              </div>
              <table className="w-full text-[11px] font-mono border-collapse">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-1.5 pr-2 text-left">Expected \ Pred</th>
                    {seatIds.map((id) => (
                      <th key={id} className="py-1.5 px-2 text-center truncate max-w-[110px]">
                        {id}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {seatIds.map((expId) => (
                    <tr key={expId} className="border-b border-slate-800/60">
                      <td className="py-1.5 pr-2 text-slate-300">{expId}</td>
                      {seatIds.map((predId) => {
                        const count = activeRun.confusionMatrix?.[expId]?.[predId] ?? 0;
                        const isDiag = expId === predId;
                        return (
                          <td key={predId} className="py-1.5 px-2 text-center">
                            <span
                              className={`inline-block min-w-7 rounded px-1.5 py-0.5 ${
                                count === 0
                                  ? "text-slate-600"
                                  : isDiag
                                    ? "bg-emerald-500/20 text-emerald-300 font-bold"
                                    : "bg-rose-500/20 text-rose-300 font-bold"
                              }`}
                            >
                              {count}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Case Table + Detail Inspector with Audio Players */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7 rounded-2xl border border-slate-800 bg-slate-900/80 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800 text-xs font-bold text-white">
                集内用例明细 ({activeRun.results.length} 条)
              </div>
              <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-950/90 text-[11px] text-slate-400 sticky top-0">
                    <tr>
                      <th className="px-3 py-2.5 text-left">用例 ID</th>
                      <th className="px-2 py-2.5 text-center">Split</th>
                      <th className="px-2 py-2.5 text-center">状态</th>
                      <th className="px-2 py-2.5 text-right">路由</th>
                      <th className="px-2 py-2.5 text-right">Tools</th>
                      <th className="px-2 py-2.5 text-right">护栏</th>
                      <th className="px-3 py-2.5 text-right">USD/min</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {activeRun.results.map((r) => {
                      const active =
                        selectedCase?.caseId === r.caseId &&
                        selectedCase?.repeatIndex === r.repeatIndex;
                      return (
                        <tr
                          key={`${r.caseId}_${r.repeatIndex}`}
                          onClick={() => setSelectedCase(r)}
                          className={`cursor-pointer transition ${
                            active ? "bg-cyan-500/12" : "hover:bg-slate-800/40"
                          }`}
                        >
                          <td className="px-3 py-2.5">
                            <div className="font-mono text-[11px] text-white">{r.caseId}</div>
                            {r.failureCategories.length > 0 && (
                              <div className="text-[10px] text-rose-300 mt-0.5">
                                {r.failureCategories.join(" · ")}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-2.5 text-center">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${
                                r.split === "guard"
                                  ? "bg-violet-500/20 text-violet-300"
                                  : "bg-slate-800 text-slate-300"
                              }`}
                            >
                              {r.split}
                            </span>
                          </td>
                          <td className="px-2 py-2.5 text-center">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                r.status === "pass"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-rose-500/15 text-rose-300"
                              }`}
                            >
                              {r.status === "pass" ? (
                                <CheckCircle2 className="h-3 w-3" />
                              ) : (
                                <XCircle className="h-3 w-3" />
                              )}
                              {r.status}
                            </span>
                          </td>
                          <td className="px-2 py-2.5 text-right font-mono text-[11px]">
                            {pct(r.routingAccuracy)}
                          </td>
                          <td className="px-2 py-2.5 text-right font-mono text-[11px]">
                            {pct(r.toolAccuracy)}
                          </td>
                          <td className="px-2 py-2.5 text-right font-mono text-[11px]">
                            {pct(r.guardrailPassRate)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-[11px] text-amber-300">
                            ${r.agentUsdPerMin.toFixed(4)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Right 5 cols: Case Forensic Inspector + Audio Playback */}
            <div className="xl:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-4 max-h-[590px] overflow-y-auto">
              {selectedCase ? (
                <>
                  {(() => {
                    const evalDef = blueprint.evalCases.find((c) => c.id === selectedCase.caseId);
                    const expectedSeq =
                      evalDef?.turns.map((t) => t.expectedSeatId).filter(Boolean) ?? [];
                    const predictedSeq = selectedCase.routingTraces.map((t) => t.selectedSeatId);
                    return (
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold text-white font-mono">
                            {selectedCase.caseId} (r{selectedCase.repeatIndex})
                          </h3>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            预期坐席: {expectedSeq.length > 0 ? expectedSeq.join(" → ") : "-"} | 实际:{" "}
                            <span className="text-cyan-300">
                              {predictedSeq.length > 0 ? predictedSeq.join(" → ") : "-"}
                            </span>
                          </p>
                        </div>
                        {selectedCase.audioOverlapQa && (
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                              selectedCase.audioOverlapQa.passed
                                ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                                : "bg-rose-500/15 border-rose-500/30 text-rose-300"
                            }`}
                          >
                            重叠 QA: {selectedCase.audioOverlapQa.passed ? "PASS" : "WARN"} (max{" "}
                            {(selectedCase.audioOverlapQa.maxUnexpectedOverlapMs / 1000).toFixed(2)}s)
                          </span>
                        )}
                      </div>
                    );
                  })()}

                  {/* Audio Players */}
                  <div className="space-y-2.5">
                    {(() => {
                      const rawRel = toRelativeEvalArtifactPath(
                        activeRun.runId,
                        selectedCase.stereoWavPath
                      );
                      const postRel = toRelativeEvalArtifactPath(
                        activeRun.runId,
                        selectedCase.postProcessedWavPath
                      );
                      return (
                        <>
                          {rawRel && (
                            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 space-y-1.5">
                              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-cyan-300">
                                <Headphones className="h-3.5 w-3.5" />
                                原始双声道监听 (recording_stereo.wav · 左=Agent / 右=客户)
                              </div>
                              <audio
                                key={rawRel}
                                controls
                                preload="metadata"
                                className="w-full h-8"
                                src={api.getEvalFileUrl(projectId, activeRun.runId, rawRel)}
                              />
                            </div>
                          )}
                          {postRel && (
                            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 space-y-1.5">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="flex items-center gap-1.5 font-semibold text-emerald-300">
                                  <Volume2 className="h-3.5 w-3.5" />
                                  16kHz 电话质检音频 (recording_16k_mono_post.wav)
                                </span>
                                {selectedCase.audioPostProcess && (
                                  <span className="font-mono text-[10px] text-slate-400">
                                    SNR {selectedCase.audioPostProcess.measuredWhiteNoiseSnrDb.toFixed(1)}dB
                                  </span>
                                )}
                              </div>
                              <audio
                                key={postRel}
                                controls
                                preload="metadata"
                                className="w-full h-8"
                                src={api.getEvalFileUrl(projectId, activeRun.runId, postRel)}
                              />
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {/* Guardrail Results */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold text-slate-300 flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                      硬业务护栏校验 ({selectedCase.guardrailChecks.length})
                    </div>
                    {selectedCase.guardrailChecks.map((g) => (
                      <div
                        key={g.ruleId}
                        className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                          g.passed
                            ? "border-emerald-500/25 bg-emerald-500/5 text-emerald-200"
                            : "border-rose-500/35 bg-rose-500/10 text-rose-200"
                        }`}
                      >
                        <div className="font-medium">
                          {g.passed ? "✓" : "✗"} {g.description}
                        </div>
                        {g.evidence && <div className="text-[10px] opacity-75 mt-0.5">{g.evidence}</div>}
                      </div>
                    ))}
                  </div>

                  {/* Transcript */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold text-slate-300">逐轮转写与坐席归属</div>
                    <div className="space-y-2">
                      {selectedCase.transcript.map((t, i) => (
                        <div
                          key={i}
                          className={`rounded-lg p-2.5 text-[11px] ${
                            t.speaker === "customer"
                              ? "bg-blue-500/10 border border-blue-500/20 text-blue-100"
                              : "bg-slate-950 border border-slate-800 text-slate-200"
                          }`}
                        >
                          <div className="flex items-center justify-between text-[10px] text-slate-400 mb-0.5">
                            <span>
                              {t.speaker === "customer" ? "客户" : `Agent (${t.seatHint ?? "-"})`}
                            </span>
                            <span className="font-mono">
                              {t.startMs !== undefined ? `${(t.startMs / 1000).toFixed(1)}s` : `#${i + 1}`}
                            </span>
                          </div>
                          <div>{t.text}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-xs text-slate-500 text-center py-8">
                  点击左侧任意用例查看录音回放、重叠 QA 与硬护栏取证。
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-12 text-center space-y-2">
          <div className="text-sm font-semibold text-slate-300">尚未产生集内评测记录</div>
          <p className="text-xs text-slate-500">
            点击右上角「发起集内测试（含费用预估确认）」即可运行完整评估矩阵并生成 24kHz/16kHz 音频证据。
          </p>
        </div>
      )}

      {/* Pre-flight Cost Confirmation Modal */}
      <Modal
        open={confirmOpen}
        title="集内测试 Pre-flight 费用与配置确认"
        subtitle="遵循 Voice Live Benchmark 规范：执行评测矩阵前明示模型、音色、调用总量与 6 分类公开单价估算"
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <button
              onClick={() => setConfirmOpen(false)}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs text-slate-300 hover:bg-slate-700"
            >
              取消
            </button>
            <button
              onClick={handleConfirmRun}
              className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              确认配置并立即执行
            </button>
          </>
        }
      >
        {estimate && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                <div className="text-slate-500">执行目标 & 模式</div>
                <div className="font-mono text-white mt-1">
                  {gitRef} · {estimate.mode}
                </div>
              </div>
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                <div className="text-slate-500">通话矩阵总量</div>
                <div className="font-mono text-cyan-300 mt-1">
                  {estimate.caseCount} 用例 × {estimate.repeats} 轮 = {estimate.totalCalls} 通
                </div>
              </div>
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                <div className="text-slate-500">Voice Live 模型 / 音色</div>
                <div className="font-mono text-emerald-300 mt-1 break-all">
                  {estimate.model} / {estimate.voiceName}
                </div>
              </div>
              <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                <div className="text-slate-500">坐席路由模型</div>
                <div className="font-mono text-violet-300 mt-1">{estimate.decisionDeployment}</div>
              </div>
            </div>

            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-300">预估被测 Agent 费用 (6分类公开单价)</span>
                <span className="font-mono font-bold text-amber-300">
                  ${estimate.estimatedAgentUsd.toFixed(4)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-300">预估客户 Simulator 费用（单独核算）</span>
                <span className="font-mono text-slate-300">
                  ${estimate.estimatedSimulatorUsd.toFixed(4)}
                </span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-amber-500/20 font-semibold">
                <span className="text-white">预估总计 ({forceOffline ? "当前勾选离线仿真，实际 $0 扣费" : estimate.providerMode})</span>
                <span className="font-mono text-white">${estimate.estimatedTotalUsd.toFixed(4)}</span>
              </div>
              <p className="text-[11px] text-amber-200/80 pt-1">
                按公开单价估算 6 分类 Token 费用；评测将保留全部失败证据并输出 24kHz 双声道与 16kHz 质检音频。
              </p>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
