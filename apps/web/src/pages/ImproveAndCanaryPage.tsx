import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Code2,
  Download,
  GitMerge,
  GitPullRequest,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  XCircle
} from "lucide-react";
import { Modal } from "../components/Modal";
import { api } from "../lib/api";
import type {
  Blueprint,
  CanaryRolloutState,
  EvalMode,
  ImprovementEvent,
  ImprovementJob,
  PRRecord
} from "../lib/types";

interface ImproveAndCanaryPageProps {
  projectId: string | null;
  blueprint: Blueprint | null;
  prs: PRRecord[];
  canaryState: CanaryRolloutState | null;
  onRefreshAll: () => Promise<void>;
  onOpenSimulatorWithRef: (gitRef: string) => void;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const signedPct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;

export function ImproveAndCanaryPage({
  projectId,
  blueprint,
  prs,
  canaryState,
  onRefreshAll,
  onOpenSimulatorWithRef
}: ImproveAndCanaryPageProps) {
  // Recursive improvement form
  const [maxIterations, setMaxIterations] = useState(3);
  const [targetPassRate, setTargetPassRate] = useState(0.95);
  const [maxBudgetUsd, setMaxBudgetUsd] = useState(2.0);
  const [evalMode, setEvalMode] = useState<EvalMode>("dual-voicelive");
  const [forceOffline, setForceOffline] = useState(true);
  const [activeJob, setActiveJob] = useState<ImprovementJob | null>(null);
  const [liveEvents, setLiveEvents] = useState<ImprovementEvent[]>([]);
  const [startingJob, setStartingJob] = useState(false);
  const unsubRef = useRef<(() => void) | null>(null);

  // PR Inspector & Human Confirmation Merge
  const [selectedPrId, setSelectedPrId] = useState<string>("");
  const [prDetail, setPrDetail] = useState<{
    pr: PRRecord;
    comparisonMarkdown: string | null;
  } | null>(null);
  const [approvedBy, setApprovedBy] = useState("Shawn");
  const [approvalNote, setApprovalNote] = useState("");
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [prActionLoading, setPrActionLoading] = useState(false);

  // Canary Rollout Human-Confirmed Controls
  const [selectedCanaryTag, setSelectedCanaryTag] = useState<string>("");
  const [canaryWeight, setCanaryWeight] = useState<number>(10);
  const [canaryActor, setCanaryActor] = useState("Shawn");
  const [canaryNote, setCanaryNote] = useState("");
  const [canaryActionLoading, setCanaryActionLoading] = useState(false);
  const [canaryConfirm, setCanaryConfirm] = useState<
    | null
    | { action: "start" | "weight" | "promote" | "rollback"; title: string; summary: string }
  >(null);
  const [exportedConfig, setExportedConfig] = useState<Record<string, unknown> | null>(null);

  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (prs.length > 0 && !prs.some((p) => p.prId === selectedPrId)) {
      const preferred =
        prs.find((p) => p.status === "open" && p.comparison?.recommendation === "approve_recommended") ??
        prs.find((p) => p.status === "open") ??
        prs[0]!;
      setSelectedPrId(preferred.prId);
    } else if (prs.length === 0) {
      setSelectedPrId("");
      setPrDetail(null);
    }
  }, [prs, selectedPrId]);

  useEffect(() => {
    if (!projectId || !selectedPrId) return;
    let cancelled = false;
    api
      .getPRDetail(projectId, selectedPrId)
      .then((res) => {
        if (!cancelled) setPrDetail(res);
      })
      .catch(() => {
        if (!cancelled) setPrDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, selectedPrId, prs]);

  useEffect(() => {
    if (!canaryState) return;
    const candidates = canaryState.versions.filter(
      (v) => v.tag !== canaryState.stableVersion.tag
    );
    if (candidates.length > 0 && !candidates.some((c) => c.tag === selectedCanaryTag)) {
      setSelectedCanaryTag(candidates[candidates.length - 1]!.tag);
    }
    if (canaryState.status === "canary_active") {
      setCanaryWeight(canaryState.canaryWeightPercent);
    }
  }, [canaryState, selectedCanaryTag]);

  if (!projectId || !blueprint) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-12 text-center text-sm text-slate-400">
        请先在「01 项目接入向导」加载演示项目或上传通话样本。
      </div>
    );
  }

  const handleStartImprove = async () => {
    setStartingJob(true);
    setBanner(null);
    setLiveEvents([]);
    unsubRef.current?.();
    try {
      const { job } = await api.startImproveJob(projectId, {
        maxIterations,
        targetPassRate,
        maxBudgetUsd,
        evalMode,
        repeats: 1,
        forceOffline
      });
      setActiveJob(job);
      unsubRef.current = api.subscribeImproveEvents(projectId, job.jobId, {
        onEvent: (evt) => {
          setLiveEvents((prev) => [...prev, evt]);
          if (evt.type === "pr_created" || evt.type === "pr_compared") {
            void onRefreshAll();
          }
        },
        onDone: (finalJob) => {
          setActiveJob(finalJob);
          void onRefreshAll().then(() => {
            if (finalJob.bestPrId) {
              setSelectedPrId(finalJob.bestPrId);
            }
          });
          setBanner({
            type: "ok",
            text: `递归自改进已完成（${finalJob.stopReason ?? finalJob.status}），共生成 ${finalJob.iterations.length} 个待审阅 PR。所有 PR 均未自动合并，请检查下方 Diff 与 A/B 对比后人工确认。`
          });
        }
      });
    } catch (err) {
      setBanner({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setStartingJob(false);
    }
  };

  const handleConfirmMergePR = async () => {
    if (!prDetail) return;
    if (!approvedBy.trim()) {
      setBanner({ type: "err", text: "请填写审批人姓名后再确认合并。" });
      return;
    }
    setPrActionLoading(true);
    setMergeModalOpen(false);
    setBanner(null);
    try {
      const res = await api.mergePR(projectId, prDetail.pr.prId, {
        approvedBy: approvedBy.trim(),
        note: approvalNote.trim() || undefined
      });
      await onRefreshAll();
      const newTag = res.releaseTag ?? res.pr.mergedTag;
      if (newTag) {
        setSelectedCanaryTag(newTag);
      }
      setBanner({
        type: "ok",
        text: `PR #${res.pr.number} 已由 ${approvedBy.trim()} 确认合并至 main 并生成不可变版本 Tag「${newTag ?? ""}」。当前灰度流量仍保持 0%，请在下方「人类确认灰度上线中心」手动启动灰度放量！`
      });
    } catch (err) {
      setBanner({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setPrActionLoading(false);
    }
  };

  const handleRejectPR = async () => {
    if (!prDetail) return;
    setPrActionLoading(true);
    setBanner(null);
    try {
      await api.rejectPR(projectId, prDetail.pr.prId, {
        rejectedBy: approvedBy.trim() || "Shawn",
        reason: approvalNote.trim() || "人工评审拒绝"
      });
      await onRefreshAll();
      setBanner({ type: "ok", text: `已将 PR #${prDetail.pr.number} 标记为 rejected。` });
    } catch (err) {
      setBanner({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setPrActionLoading(false);
    }
  };

  const executeCanaryAction = async () => {
    if (!canaryConfirm) return;
    setCanaryActionLoading(true);
    setBanner(null);
    const action = canaryConfirm.action;
    setCanaryConfirm(null);
    try {
      if (action === "start") {
        await api.startCanary(projectId, {
          canaryTag: selectedCanaryTag,
          weightPercent: canaryWeight,
          actor: canaryActor.trim() || "Shawn",
          note: canaryNote.trim() || `人类确认开启 ${canaryWeight}% 灰度流量`
        });
        setBanner({
          type: "ok",
          text: `已由 ${canaryActor} 确认开启灰度：${selectedCanaryTag} 当前承接 ${canaryWeight}% 流量。`
        });
      } else if (action === "weight") {
        await api.updateCanaryWeight(projectId, {
          weightPercent: canaryWeight,
          actor: canaryActor.trim() || "Shawn",
          note: canaryNote.trim() || `调整灰度权重至 ${canaryWeight}%`
        });
        setBanner({
          type: "ok",
          text: `已由 ${canaryActor} 确认将灰度权重调整至 ${canaryWeight}%。`
        });
      } else if (action === "promote") {
        const res = await api.promoteCanary(projectId, {
          actor: canaryActor.trim() || "Shawn",
          note: canaryNote.trim() || "确认灰度指标达标，全量切流 100%"
        });
        setBanner({
          type: "ok",
          text: `全量上线成功！生产 Stable 版本已由 ${canaryActor} 切换至 ${res.canary.stableVersion.tag} (100%)。`
        });
      } else if (action === "rollback") {
        const res = await api.rollbackCanary(projectId, {
          actor: canaryActor.trim() || "Shawn",
          note: canaryNote.trim() || "人工触发一键回滚"
        });
        setBanner({
          type: "ok",
          text: `一键回滚完成！已将流量 100% 切回 Stable 版本 ${res.canary.stableVersion.tag}。`
        });
      }
      await onRefreshAll();
    } catch (err) {
      setBanner({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setCanaryActionLoading(false);
    }
  };

  const handleExportConfig = async () => {
    try {
      const res = await api.exportDeploymentConfig(projectId);
      setExportedConfig(res.deploymentConfig);
    } catch (err) {
      setBanner({ type: "err", text: err instanceof Error ? err.message : String(err) });
    }
  };

  const candidateVersions =
    canaryState?.versions.filter((v) => v.tag !== canaryState.stableVersion.tag) ?? [];

  return (
    <div className="space-y-6">
      {banner && (
        <div
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
            banner.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-rose-500/40 bg-rose-500/10 text-rose-200"
          }`}
        >
          {banner.type === "ok" ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* SECTION 1: Recursive Self-Improvement Launcher + SSE Live Timeline */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-white flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-amber-400" />
              递归自我改进引擎（自动诊断 → 生成方案与 Git PR → A/B 集内验证）
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              严格零自动合并 / 零自动上线：系统仅在独立分支生成改进方案与 PR 对比报告，由人类审阅 Diff 与指标后显式确认合并及灰度放量
            </p>
          </div>
          <button
            onClick={handleStartImprove}
            disabled={startingJob || activeJob?.status === "running"}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 px-4 py-2.5 text-xs font-semibold text-white hover:from-amber-400 hover:to-orange-500 transition disabled:opacity-50 shadow-lg shadow-amber-950/40"
          >
            <Play className="h-3.5 w-3.5" />
            {activeJob?.status === "running"
              ? "递归迭代运行中 (SSE 实时推送)..."
              : "启动递归自改进闭环"}
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
          <div>
            <label className="block text-[10px] text-slate-500 mb-1">最大迭代轮次</label>
            <input
              type="number"
              min={1}
              max={6}
              value={maxIterations}
              onChange={(e) => setMaxIterations(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-500 mb-1">目标通过率</label>
            <input
              type="number"
              min={0.5}
              max={1}
              step={0.05}
              value={targetPassRate}
              onChange={(e) => setTargetPassRate(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-500 mb-1">预算上限 (USD)</label>
            <input
              type="number"
              min={0.2}
              max={20}
              step={0.2}
              value={maxBudgetUsd}
              onChange={(e) => setMaxBudgetUsd(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-500 mb-1">验证模式</label>
            <select
              value={evalMode}
              onChange={(e) => setEvalMode(e.target.value as EvalMode)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              <option value="dual-voicelive">dual-voicelive</option>
              <option value="routing-eval">routing-eval</option>
            </select>
          </div>
          <div className="flex items-end pb-1">
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={forceOffline}
                onChange={(e) => setForceOffline(e.target.checked)}
                className="accent-amber-500"
              />
              离线仿真 (Offline)
            </label>
          </div>
        </div>

        {/* Live SSE Timeline */}
        {liveEvents.length > 0 && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3.5 space-y-1.5 max-h-48 overflow-y-auto">
            <div className="text-[11px] font-semibold text-amber-300 mb-1">
              实时改进流 (SSE Events · {liveEvents.length})
            </div>
            {liveEvents.map((evt, idx) => (
              <div key={idx} className="text-[11px] font-mono text-slate-300 flex items-start gap-2">
                <span className="text-slate-500">[{idx + 1}]</span>
                <span>
                  {evt.type === "job_started" &&
                    `开始递归改进任务 ${evt.jobId} (maxIterations=${evt.maxIterations})`}
                  {evt.type === "baseline_evaluated" &&
                    evt.summary &&
                    `基线评测完成: Pass ${pct(evt.summary.passRate)} (opt ${pct(
                      evt.summary.optimizePassRate
                    )}, guard ${pct(evt.summary.guardPassRate)}, 路由 ${pct(
                      evt.summary.routingAccuracy
                    )})`}
                  {evt.type === "iteration_diagnosed" &&
                    evt.diagnosis &&
                    `第 ${evt.iteration} 轮根因诊断: 发现 ${evt.diagnosis.totalFailedCases} 项失败 (${evt.diagnosis.clusters
                      .map((c) => `${c.category}:${c.caseIds.length}`)
                      .join(", ")})`}
                  {evt.type === "proposal_generated" &&
                    evt.proposal &&
                    `第 ${evt.iteration} 轮生成优化方案: ${evt.proposal.title}`}
                  {evt.type === "pr_created" &&
                    evt.pr &&
                    `已创建独立分支与 PR #${evt.pr.number} (${evt.pr.prId}, 分支 ${evt.pr.sourceBranch})`}
                  {evt.type === "pr_compared" &&
                    evt.comparison &&
                    `第 ${evt.iteration} 轮 PR 对比完成: Pass ${pct(
                      evt.comparison.metrics.passRate.baseline
                    )} → ${pct(evt.comparison.metrics.passRate.candidate)} (${signedPct(
                      evt.comparison.metrics.passRate.delta
                    )}) · 推荐 ${evt.comparison.recommendation} · ${evt.reason}`}
                  {evt.type === "job_finished" &&
                    `递归循环结束: bestPrId=${evt.bestPrId ?? "none"} (${evt.job?.stopReason ?? "done"})`}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* SECTION 2: PR List + A/B Comparison + Unified Diff + Human Merge Confirmation */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left 4 cols: PR list */}
        <div className="xl:col-span-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <GitPullRequest className="h-4 w-4 text-cyan-400" />
              改进方案 PR 列表 ({prs.length})
            </h2>
          </div>

          {prs.length === 0 ? (
            <div className="rounded-xl bg-slate-950/70 p-6 text-center text-xs text-slate-500">
              暂无 PR。点击上方「启动递归自改进闭环」或在蓝图工作室手动提交 PR。
            </div>
          ) : (
            <div className="space-y-2 max-h-[600px] overflow-y-auto">
              {prs.map((pr) => {
                const selected = pr.prId === selectedPrId;
                const delta = pr.comparison?.metrics.passRate.delta;
                return (
                  <button
                    key={pr.prId}
                    onClick={() => setSelectedPrId(pr.prId)}
                    className={`w-full text-left rounded-xl border p-3.5 transition space-y-1.5 ${
                      selected
                        ? "border-cyan-500 bg-cyan-500/10"
                        : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-white">
                        PR #{pr.number}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          pr.status === "merged"
                            ? "bg-violet-500/20 text-violet-300"
                            : pr.status === "rejected"
                              ? "bg-slate-800 text-slate-400"
                              : "bg-emerald-500/20 text-emerald-300"
                        }`}
                      >
                        {pr.status}
                      </span>
                    </div>
                    <div className="text-xs font-medium text-slate-200 line-clamp-2">
                      {pr.title}
                    </div>
                    <div className="flex items-center justify-between text-[11px] pt-1">
                      <span className="font-mono text-slate-500 truncate max-w-[150px]">
                        {pr.sourceBranch}
                      </span>
                      {delta !== undefined && (
                        <span
                          className={`font-mono font-bold ${
                            delta > 0
                              ? "text-emerald-300"
                              : delta < 0
                                ? "text-rose-300"
                                : "text-slate-400"
                          }`}
                        >
                          Pass {signedPct(delta)}
                        </span>
                      )}
                    </div>
                    {pr.mergedTag && (
                      <div className="text-[10px] font-mono text-violet-300">
                        Tag: {pr.mergedTag} · 审批人 {pr.approvedBy}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right 8 cols: PR Comparison Report + Diff + Human Confirmation */}
        <div className="xl:col-span-8 rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-4">
          {prDetail ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-cyan-300">
                      PR #{prDetail.pr.number}
                    </span>
                    <h3 className="text-base font-bold text-white">{prDetail.pr.title}</h3>
                    {prDetail.pr.comparison && (
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold border ${
                          prDetail.pr.comparison.recommendation === "approve_recommended"
                            ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                            : prDetail.pr.comparison.recommendation === "reject_recommended"
                              ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
                              : "bg-amber-500/15 border-amber-500/40 text-amber-300"
                        }`}
                      >
                        {prDetail.pr.comparison.recommendation}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    分支 <code className="text-slate-200">{prDetail.pr.sourceBranch}</code> →{" "}
                    <code className="text-slate-200">{prDetail.pr.targetBranch}</code> · Spoiler
                    Check:{" "}
                    <span
                      className={
                        prDetail.pr.spoilerCheckPassed ? "text-emerald-300" : "text-rose-300"
                      }
                    >
                      {prDetail.pr.spoilerCheckPassed ? "通过" : "失败"}
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => onOpenSimulatorWithRef(prDetail.pr.sourceBranch)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 transition"
                  >
                    在模拟台试驾此 PR
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>

                  {prDetail.pr.status === "open" && (
                    <>
                      <button
                        onClick={() => setMergeModalOpen(true)}
                        disabled={prActionLoading}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                      >
                        <GitMerge className="h-3.5 w-3.5" />
                        人工确认合并 PR
                      </button>
                      <button
                        onClick={handleRejectPR}
                        disabled={prActionLoading}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 transition disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        拒绝
                      </button>
                    </>
                  )}
                </div>
              </div>

              {prDetail.pr.proposal && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs space-y-1">
                  <div className="font-semibold text-amber-300">
                    优化策略 ({prDetail.pr.proposal.strategy})
                  </div>
                  <p className="text-slate-300">
                    {prDetail.pr.proposal.diagnosisSummary || prDetail.pr.proposal.summary}
                  </p>
                  <div className="text-[11px] text-slate-400">
                    预期影响：{prDetail.pr.proposal.expectedImpact}
                  </div>
                </div>
              )}

              {/* Baseline vs PR A/B Metric Comparison */}
              {prDetail.pr.comparison && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                      <TrendingUp className="h-4 w-4 text-emerald-400" />
                      Baseline vs Candidate (PR) A/B 效果对比
                    </h4>
                    <div className="flex items-center gap-2 text-[11px] font-mono">
                      <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                        修复 {prDetail.pr.comparison.counts.fixed}
                      </span>
                      <span className="rounded bg-rose-500/15 px-2 py-0.5 text-rose-300">
                        回退 {prDetail.pr.comparison.counts.regressed}
                      </span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
                        仍失败 {prDetail.pr.comparison.counts.stillFailing}
                      </span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-cyan-300">
                        保持通过 {prDetail.pr.comparison.counts.unchangedPass}
                      </span>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-800">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-950 text-[11px] text-slate-400">
                        <tr>
                          <th className="px-3 py-2 text-left">指标</th>
                          <th className="px-3 py-2 text-right">Baseline</th>
                          <th className="px-3 py-2 text-right">Candidate (PR)</th>
                          <th className="px-3 py-2 text-right">Delta</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                        {[
                          { label: "总体通过率 (Pass Rate)", m: prDetail.pr.comparison.metrics.passRate, fmt: "pct" },
                          { label: "Optimize 训练集通过率", m: prDetail.pr.comparison.metrics.optimizePassRate, fmt: "pct" },
                          { label: "Guard 防过拟合通过率", m: prDetail.pr.comparison.metrics.guardPassRate, fmt: "pct" },
                          { label: "Decision-1 路由准确率", m: prDetail.pr.comparison.metrics.routingAccuracy, fmt: "pct" },
                          { label: "最小权限 Tool 准确率", m: prDetail.pr.comparison.metrics.toolAccuracy, fmt: "pct" },
                          { label: "硬业务护栏通过率", m: prDetail.pr.comparison.metrics.guardrailPassRate, fmt: "pct" },
                          { label: "Agent 加权 USD/min", m: prDetail.pr.comparison.metrics.agentWeightedUsdPerMin, fmt: "usd" }
                        ].map((row) => {
                          const isGood =
                            row.fmt === "usd" ? row.m.delta <= 0 : row.m.delta > 0;
                          const isBad =
                            row.fmt === "usd" ? row.m.delta > 0.005 : row.m.delta < 0;
                          return (
                            <tr key={row.label}>
                              <td className="px-3 py-2 font-sans text-slate-200">{row.label}</td>
                              <td className="px-3 py-2 text-right text-slate-400">
                                {row.fmt === "pct"
                                  ? pct(row.m.baseline)
                                  : `$${row.m.baseline.toFixed(4)}`}
                              </td>
                              <td className="px-3 py-2 text-right text-white font-semibold">
                                {row.fmt === "pct"
                                  ? pct(row.m.candidate)
                                  : `$${row.m.candidate.toFixed(4)}`}
                              </td>
                              <td
                                className={`px-3 py-2 text-right font-bold ${
                                  isBad
                                    ? "text-rose-400"
                                    : isGood
                                      ? "text-emerald-400"
                                      : "text-slate-400"
                                }`}
                              >
                                {row.fmt === "pct"
                                  ? signedPct(row.m.delta)
                                  : `${row.m.delta >= 0 ? "+" : ""}$${row.m.delta.toFixed(4)}`}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Per-case deltas */}
                  <div className="flex flex-wrap gap-1.5">
                    {prDetail.pr.comparison.caseDeltas.map((cd) => (
                      <span
                        key={cd.caseId}
                        className={`rounded-lg border px-2 py-1 font-mono text-[10px] ${
                          cd.outcome === "FIXED"
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                            : cd.outcome === "REGRESSED"
                              ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                              : cd.outcome === "UNCHANGED_PASS"
                                ? "border-slate-700 bg-slate-900 text-slate-400"
                                : "border-amber-500/30 bg-amber-500/10 text-amber-200"
                        }`}
                      >
                        {cd.outcome === "FIXED"
                          ? "↑ FIXED"
                          : cd.outcome === "REGRESSED"
                            ? "↓ REGRESSED"
                            : cd.outcome === "UNCHANGED_PASS"
                              ? "✓ PASS"
                              : "• FAIL"}{" "}
                        {cd.caseId} ({cd.split})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Unified Git Diff Viewer */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <Code2 className="h-4 w-4 text-violet-400" />
                    Git Unified Diff ({prDetail.pr.changedFiles.length} 个变更文件)
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {prDetail.pr.baseCommitSha.slice(0, 7)}..{prDetail.pr.headCommitSha.slice(0, 7)}
                  </span>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed max-h-64 overflow-auto">
                  {(prDetail.pr.diffText || "无文本差异").split("\n").map((line, i) => (
                    <div
                      key={i}
                      className={`whitespace-pre ${
                        line.startsWith("+") && !line.startsWith("+++")
                          ? "bg-emerald-500/10 text-emerald-300"
                          : line.startsWith("-") && !line.startsWith("---")
                            ? "bg-rose-500/10 text-rose-300"
                            : line.startsWith("@@") || line.startsWith("diff --git")
                              ? "text-cyan-400 font-semibold"
                              : "text-slate-400"
                      }`}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-xs text-slate-500">
              从左侧选择一个 PR 查看 Baseline vs PR 指标对比与完整 Git Diff。
            </div>
          )}
        </div>
      </section>

      {/* SECTION 3: Human-Confirmed Canary Rollout Center */}
      {canaryState && (
        <section className="rounded-2xl border border-amber-500/30 bg-gradient-to-br from-slate-900 via-slate-900 to-amber-950/15 p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-amber-400" />
                人类确认灰度上线与生产切流中心 (Canary Rollout Gateway)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                合并 PR 仅注册不可变版本 Tag，绝不自动放量。每一次灰度启动、调权、全量转正与回滚均需人类操作人显式确认并写入审计日志。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => onOpenSimulatorWithRef("__canary__")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                用灰度分流试驾通话
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={handleExportConfig}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                <Download className="h-3.5 w-3.5" />
                导出生产部署配置 JSON
              </button>
            </div>
          </div>

          {/* Visual Traffic Split Bar */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between text-xs">
              <div>
                <span className="text-slate-400">生产 Stable：</span>
                <span className="font-mono font-bold text-emerald-300">
                  {canaryState.stableVersion.tag} ({100 - canaryState.canaryWeightPercent}%)
                </span>
              </div>
              <div>
                <span className="text-slate-400">灰度 Canary：</span>
                <span className="font-mono font-bold text-amber-300">
                  {canaryState.canaryVersion
                    ? `${canaryState.canaryVersion.tag} (${canaryState.canaryWeightPercent}%)`
                    : "未开启 (0%)"}
                </span>
              </div>
            </div>
            <div className="h-3.5 rounded-full bg-slate-800 overflow-hidden flex">
              <div
                className="bg-emerald-500 transition-all duration-500"
                style={{ width: `${100 - canaryState.canaryWeightPercent}%` }}
              />
              <div
                className="bg-amber-500 transition-all duration-500"
                style={{ width: `${canaryState.canaryWeightPercent}%` }}
              />
            </div>
          </div>

          {/* Controls + Side-by-Side Metrics */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-6 rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] text-slate-500 mb-1">
                    候选灰度版本 (已合并不可变 Tag)
                  </label>
                  <select
                    value={selectedCanaryTag}
                    onChange={(e) => setSelectedCanaryTag(e.target.value)}
                    disabled={canaryState.status === "canary_active" || candidateVersions.length === 0}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-white disabled:opacity-50"
                  >
                    {candidateVersions.length === 0 ? (
                      <option value="">请先人工确认合并一个 PR 生成新版本 Tag</option>
                    ) : (
                      candidateVersions.map((v) => (
                        <option key={v.tag} value={v.tag}>
                          {v.tag} ({v.commitSha.slice(0, 7)})
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-500 mb-1">操作人 (必填审计)</label>
                  <input
                    value={canaryActor}
                    onChange={(e) => setCanaryActor(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">目标灰度流量权重</span>
                  <span className="font-mono font-bold text-amber-300">{canaryWeight}%</span>
                </div>
                <div className="flex items-center gap-2">
                  {[10, 25, 50, 75].map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setCanaryWeight(w)}
                      className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] ${
                        canaryWeight === w
                          ? "border-amber-500 bg-amber-500/20 text-amber-200"
                          : "border-slate-800 bg-slate-900 text-slate-400 hover:text-white"
                      }`}
                    >
                      {w}%
                    </button>
                  ))}
                  <input
                    type="range"
                    min={5}
                    max={95}
                    step={5}
                    value={canaryWeight}
                    onChange={(e) => setCanaryWeight(Number(e.target.value))}
                    className="flex-1 accent-amber-500"
                  />
                </div>
              </div>

              <input
                value={canaryNote}
                onChange={(e) => setCanaryNote(e.target.value)}
                placeholder="审批备注（如：集内 guard 100% 通过，开始 10% 灰度观测）"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
              />

              <div className="flex flex-wrap gap-2 pt-1">
                {canaryState.status !== "canary_active" ? (
                  <button
                    disabled={!selectedCanaryTag || canaryActionLoading}
                    onClick={() =>
                      setCanaryConfirm({
                        action: "start",
                        title: "确认开启灰度上线",
                        summary: `将候选版本 ${selectedCanaryTag} 以 ${canaryWeight}% 流量接入灰度分流（Stable ${canaryState.stableVersion.tag} 保留 ${100 - canaryWeight}%）。操作人：${canaryActor}。`
                      })
                    }
                    className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 transition disabled:opacity-40"
                  >
                    确认开启灰度 ({canaryWeight}%)
                  </button>
                ) : (
                  <>
                    <button
                      disabled={canaryActionLoading}
                      onClick={() =>
                        setCanaryConfirm({
                          action: "weight",
                          title: "确认调整灰度流量权重",
                          summary: `将灰度版本 ${canaryState.canaryVersion?.tag} 的流量权重调整为 ${canaryWeight}%。操作人：${canaryActor}。`
                        })
                      }
                      className="rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-500 transition"
                    >
                      确认调整权重至 {canaryWeight}%
                    </button>
                    <button
                      disabled={canaryActionLoading}
                      onClick={() =>
                        setCanaryConfirm({
                          action: "promote",
                          title: "确认全量上线 (Promote 100%)",
                          summary: `将灰度版本 ${canaryState.canaryVersion?.tag} 升级为 100% 生产 Stable 版本，替换当前 ${canaryState.stableVersion.tag}。操作人：${canaryActor}。`
                        })
                      }
                      className="rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition"
                    >
                      全量上线 (100%)
                    </button>
                    <button
                      disabled={canaryActionLoading}
                      onClick={() =>
                        setCanaryConfirm({
                          action: "rollback",
                          title: "确认一键回滚至 Stable",
                          summary: `立即将所有流量 100% 回滚至 Stable 版本 ${canaryState.stableVersion.tag}，灰度权重归零。操作人：${canaryActor}。`
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-500/50 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 transition"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      一键回滚 (0%)
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Side-by-side Live Stable vs Canary Metrics */}
            <div className="xl:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(["stable", "canary"] as const).map((bucketKey) => {
                const m = canaryState.metrics[bucketKey];
                const avgLat = m.turns > 0 ? m.totalDecisionLatencyMs / m.turns : 0;
                const toolErrRate = m.toolCalls > 0 ? m.toolErrors / m.toolCalls : 0;
                return (
                  <div
                    key={bucketKey}
                    className={`rounded-xl border p-4 space-y-2 ${
                      bucketKey === "canary"
                        ? "border-amber-500/30 bg-amber-500/5"
                        : "border-emerald-500/25 bg-emerald-500/5"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-white uppercase">
                        {bucketKey === "stable" ? "Stable 实时指标" : "Canary 灰度实时指标"}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {bucketKey === "stable"
                          ? canaryState.stableVersion.tag
                          : (canaryState.canaryVersion?.tag ?? "-")}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div>
                        <div className="text-slate-500">会话 / 轮次</div>
                        <div className="font-mono font-bold text-white">
                          {m.sessions} / {m.turns}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">坐席切换次数</div>
                        <div className="font-mono font-bold text-cyan-300">{m.seatSwitches}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">路由均延迟</div>
                        <div className="font-mono font-bold text-violet-300">
                          {avgLat.toFixed(0)} ms
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Tool 失败率 / 费用</div>
                        <div className="font-mono font-bold text-amber-300">
                          {pct(toolErrRate)} · ${m.totalUsd.toFixed(4)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Audit History */}
              <div className="sm:col-span-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3 max-h-36 overflow-y-auto space-y-1">
                <div className="text-[11px] font-bold text-slate-300">
                  灰度发布人工审计日志 ({canaryState.history.length})
                </div>
                {[...canaryState.history].reverse().map((a, idx) => (
                  <div key={idx} className="text-[10px] font-mono text-slate-400 flex justify-between gap-2">
                    <span className="truncate">
                      [{a.action}] by <span className="text-white">{a.actor}</span> · weight{" "}
                      {a.toWeight}% {a.canaryTag ? `(${a.canaryTag})` : ""} {a.note ? `— ${a.note}` : ""}
                    </span>
                    <span className="shrink-0 text-slate-500">
                      {new Date(a.timestamp).toLocaleTimeString("zh-CN")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Human Merge Confirmation Modal */}
      <Modal
        open={mergeModalOpen}
        title={`人工确认合并 PR #${prDetail?.pr.number ?? ""}`}
        subtitle="安全护栏：合并仅将变更合入 main 并生成不可变版本 Tag，绝不会自动发布或切流"
        onClose={() => setMergeModalOpen(false)}
        footer={
          <>
            <button
              onClick={() => setMergeModalOpen(false)}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs text-slate-300"
            >
              取消
            </button>
            <button
              onClick={handleConfirmMergePR}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              我已审阅 Diff 与 A/B 对比，确认合并
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">审批人姓名 (approvedBy，必填)</label>
            <input
              value={approvedBy}
              onChange={(e) => setApprovedBy(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">审批意见（可选）</label>
            <input
              value={approvalNote}
              onChange={(e) => setApprovalNote(e.target.value)}
              placeholder="例如：对比报告通过率提升显著且 0 护栏回退，准予合入 main"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 text-[11px] text-cyan-200">
            合并完成后，新版本将出现在下方「人类确认灰度上线中心」的候选版本列表中，初始权重为{" "}
            <strong>0%</strong>，需您再次确认后才会开始 10% 灰度放量。
          </div>
        </div>
      </Modal>

      {/* Canary Action Confirmation Modal */}
      <Modal
        open={Boolean(canaryConfirm)}
        title={canaryConfirm?.title ?? ""}
        subtitle="所有灰度放量、全量切换与回滚操作均受人类确认门控并永久写入审计记录"
        onClose={() => setCanaryConfirm(null)}
        footer={
          <>
            <button
              onClick={() => setCanaryConfirm(null)}
              className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs text-slate-300"
            >
              取消
            </button>
            <button
              onClick={executeCanaryAction}
              className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500"
            >
              确认执行
            </button>
          </>
        }
      >
        <p className="text-xs leading-relaxed text-slate-200">{canaryConfirm?.summary}</p>
      </Modal>

      {/* Export Deployment Config Modal */}
      <Modal
        open={Boolean(exportedConfig)}
        title="Azure Voice Live + Microsoft-Decision-1 生产部署配置"
        subtitle="包含 Stable 与 Canary 双版本路由权重、坐席映射、gpt-realtime-2.1 与 Xiaoke HDFlash 配置"
        onClose={() => setExportedConfig(null)}
        maxWidthClass="max-w-3xl"
        footer={
          <button
            onClick={() => {
              if (!exportedConfig) return;
              const blob = new Blob([JSON.stringify(exportedConfig, null, 2)], {
                type: "application/json"
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `${projectId}-voicelive-deployment.json`;
              a.click();
              URL.revokeObjectURL(url);
            }}
            className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
          >
            下载 JSON 配置文件
          </button>
        }
      >
        <pre className="rounded-xl bg-slate-950 border border-slate-800 p-4 font-mono text-[11px] text-cyan-200 overflow-auto max-h-[55vh]">
          {JSON.stringify(exportedConfig, null, 2)}
        </pre>
      </Modal>
    </div>
  );
}
