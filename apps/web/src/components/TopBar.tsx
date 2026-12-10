import { RefreshCw, ShieldCheck, Radio } from "lucide-react";
import type { CanaryRolloutState, HealthResponse, ProjectMetadata } from "../lib/types";

interface TopBarProps {
  health: HealthResponse | null;
  projects: ProjectMetadata[];
  selectedProjectId: string | null;
  onSelectProject: (id: string) => void;
  canaryState: CanaryRolloutState | null;
  onRefresh: () => void;
  loading: boolean;
}

export function TopBar({
  health,
  projects,
  selectedProjectId,
  onSelectProject,
  canaryState,
  onRefresh,
  loading
}: TopBarProps) {
  const isLiveAzure =
    health?.providers.voiceLiveLiveReady || health?.providers.decision1LiveReady;

  return (
    <header className="h-14 shrink-0 border-b border-slate-800 bg-slate-950/90 px-6 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        <span className="text-xs font-medium text-slate-400 shrink-0">当前项目</span>
        {projects.length > 0 ? (
          <select
            value={selectedProjectId ?? ""}
            onChange={(e) => onSelectProject(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-white focus:border-cyan-500 focus:outline-none max-w-xs"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.id})
              </option>
            ))}
          </select>
        ) : (
          <span className="rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-1.5 text-xs text-slate-500">
            尚未接入项目 — 请先加载演示或上传数据
          </span>
        )}

        {canaryState && (
          <div className="hidden lg:flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px]">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-slate-400">生产 Stable:</span>
            <span className="font-mono text-emerald-300">{canaryState.stableVersion.tag}</span>
            {canaryState.status === "canary_active" && canaryState.canaryVersion && (
              <>
                <span className="text-slate-600">|</span>
                <span className="text-amber-300 font-semibold">
                  灰度 {canaryState.canaryVersion.tag} ({canaryState.canaryWeightPercent}%)
                </span>
              </>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <div
          className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium border ${
            isLiveAzure
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-cyan-500/10 border-cyan-500/30 text-cyan-300"
          }`}
          title="在 .env 配置 AZURE_VOICELIVE_ENDPOINT / AZURE_FOUNDRY_DECISION_ENDPOINT 并设 PROVIDER_MODE=azure 可切换真机 Azure 云端模式"
        >
          <Radio className="h-3 w-3" />
          <span>{isLiveAzure ? "Azure 实时云端模式" : "本地全真仿真模式 (Offline)"}</span>
        </div>

        <button
          onClick={onRefresh}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white transition disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新
        </button>
      </div>
    </header>
  );
}
