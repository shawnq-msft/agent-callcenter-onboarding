import { useState, type FormEvent } from "react";
import {
  CheckCircle2,
  FileAudio,
  FileText,
  FolderPlus,
  Rocket,
  Sparkles,
  Wrench,
  AlertTriangle,
  ArrowRight
} from "lucide-react";
import { api } from "../lib/api";
import type { Blueprint, ProfileMode, ProjectMetadata, SpoilerCheckReport } from "../lib/types";

interface OnboardingPageProps {
  projects: ProjectMetadata[];
  selectedProjectId: string | null;
  currentBlueprint: Blueprint | null;
  currentSpoilerCheck: SpoilerCheckReport | null;
  onProjectCreated: (projectId: string) => Promise<void>;
  onSelectProject: (projectId: string) => void;
  onNavigateTab: (tab: "studio" | "simulator" | "eval" | "improve") => void;
}

export function OnboardingPage({
  projects,
  selectedProjectId,
  currentBlueprint,
  currentSpoilerCheck,
  onProjectCreated,
  onSelectProject,
  onNavigateTab
}: OnboardingPageProps) {
  const [demoProfile, setDemoProfile] = useState<ProfileMode>("realistic_v0");
  const [demoLoading, setDemoLoading] = useState(false);

  const [name, setName] = useState("");
  const [domain, setDomain] = useState("汽车 4S 店售后与试驾客服");
  const [description, setDescription] = useState("");
  const [uploadProfile, setUploadProfile] = useState<ProfileMode>("realistic_v0");
  const [scriptFiles, setScriptFiles] = useState<File[]>([]);
  const [audioFiles, setAudioFiles] = useState<File[]>([]);
  const [toolFiles, setToolFiles] = useState<File[]>([]);
  const [mockFiles, setMockFiles] = useState<File[]>([]);
  const [uploadLoading, setUploadLoading] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleBootstrapDemo = async () => {
    setDemoLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.createDemoProject({
        profileMode: demoProfile,
        projectId:
          demoProfile === "realistic_v0"
            ? "demo-auto-callcenter"
            : "demo-auto-callcenter-polished"
      });
      await onProjectCreated(res.project.id);
      setSuccessMsg(
        `已成功逆向生成演示项目「${res.project.name}」：共解析 ${res.project.sourceSummary.totalCalls} 通通话（脚本 ${res.project.sourceSummary.scriptCalls} + 音频 ${res.project.sourceSummary.audioCalls}）、${res.project.sourceSummary.toolCount} 个客户工具，自动划分 ${res.blueprint.seats.length} 个专业坐席并构建 ${res.blueprint.evalCases.length} 条集内测试用例（Tag ${res.canary.stableVersion.tag}）。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDemoLoading(false);
    }
  };

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (scriptFiles.length === 0 && audioFiles.length === 0) {
      setError("请至少上传 1 份通话脚本（.jsonl/.txt/.md/.csv）或通话录音（.wav/.mp3/.flac）。");
      return;
    }
    setUploadLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const fd = new FormData();
      if (name.trim()) fd.append("projectName", name.trim());
      if (domain.trim()) fd.append("domain", domain.trim());
      if (description.trim()) fd.append("description", description.trim());
      fd.append("profileMode", uploadProfile);
      for (const f of [...scriptFiles, ...audioFiles, ...toolFiles, ...mockFiles]) {
        fd.append("files", f);
      }

      const res = await api.onboardProject(fd);
      await onProjectCreated(res.project.id);
      setSuccessMsg(
        `自定义项目「${res.project.name}」接入完成！自动生成 ${res.blueprint.seats.length} 个坐席与 ${res.blueprint.evalCases.length} 条评测用例（初始版本 ${res.canary.stableVersion.tag}）。`
      );
      setName("");
      setDescription("");
      setScriptFiles([]);
      setAudioFiles([]);
      setToolFiles([]);
      setMockFiles([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadLoading(false);
    }
  };

  const selectedMeta = projects.find((p) => p.id === selectedProjectId) ?? null;

  return (
    <div className="space-y-6">
      {/* Hero header */}
      <div className="rounded-2xl border border-cyan-500/25 bg-gradient-to-br from-slate-900 via-slate-900 to-cyan-950/35 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-xs font-medium text-cyan-300">
              <Sparkles className="h-3.5 w-3.5" />
              Azure Voice Live · 坐席 + Prompt + Tools 逆向构建工作流
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-white">
              从历史通话记录 / 录音与客户 Tools 一键构建多坐席语音 Agent
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              系统自动解析通话脚本或通过 Azure Speech Fast Transcription 转写/分轨真实录音，结合客户提供的 OpenAPI / JSON
              工具定义，逆向聚类坐席拓扑、生成防剧透 4 段式非脚本化 Prompt 与最小权限工具集；运行时采用{" "}
              <span className="font-mono text-violet-300">Microsoft-Decision-1</span> 实时识别坐席并热加载至{" "}
              <span className="font-mono text-cyan-300">gpt-realtime-2.1</span> +{" "}
              <span className="font-mono text-emerald-300">Xiaoke HDFlash TTS</span>。
            </p>
          </div>
          {currentBlueprint && (
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => onNavigateTab("studio")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 transition"
              >
                进入坐席蓝图工作室
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => onNavigateTab("simulator")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
              >
                打开实时语音模拟
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {successMsg && (
        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
          <span>{successMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* One-Click Demo Bootstrap */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400">
                <Rocket className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-white">一键体验内置汽车呼叫中心演示集</h2>
                <p className="text-xs text-slate-400">
                  含 6 条脚本通话 + 1 条 24kHz 双人通话录音 + 8 个 OpenAPI 业务工具（售前试驾 / 售后保修 / 投诉转人工）
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setDemoProfile("realistic_v0")}
                className={`rounded-xl border p-3.5 text-left transition ${
                  demoProfile === "realistic_v0"
                    ? "border-cyan-500/60 bg-cyan-500/10"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">realistic_v0（推荐演示闭环）</span>
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
                    含初始痛点
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                  模拟真实冷启动初版蓝图（存在坐席边界模糊、工具权限缺口与话术护栏漏洞），可直观体验递归自改进生成多轮 PR 并提升通过率！
                </p>
              </button>

              <button
                type="button"
                onClick={() => setDemoProfile("polished")}
                className={`rounded-xl border p-3.5 text-left transition ${
                  demoProfile === "polished"
                    ? "border-emerald-500/60 bg-emerald-500/10"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">polished（精调高基线）</span>
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                    高通过率
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                  直接生成精调后的 4 坐席标准蓝图与完整最小权限工具映射，适合快速试听实时多坐席 Voice Live 语音体验。
                </p>
              </button>
            </div>
          </div>

          <button
            onClick={handleBootstrapDemo}
            disabled={demoLoading}
            className="w-full rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 py-3 text-sm font-semibold text-white hover:from-cyan-500 hover:to-blue-500 transition disabled:opacity-50 shadow-lg shadow-cyan-950/50"
          >
            {demoLoading
              ? "正在解析通话样本、聚类坐席并初始化 Git Blueprint 仓库..."
              : `一键接入演示项目 (${demoProfile})`}
          </button>
        </section>

        {/* Custom Upload Onboarding */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6">
          <form onSubmit={handleUploadSubmit} className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/15 text-violet-400">
                <FolderPlus className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-white">上传自定义呼叫中心通话与工具</h2>
                <p className="text-xs text-slate-400">
                  支持脚本 (.jsonl/.txt/.md/.csv)、录音 (.wav/.mp3/.flac) 与客户 Tools (OpenAPI YAML / JSON)
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">项目名称</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：星途新能源客服中心"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-400 mb-1">业务领域</label>
                <input
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-3 cursor-pointer hover:border-cyan-500/60 transition block">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                  <FileText className="h-4 w-4 text-cyan-400" />
                  通话脚本 ({scriptFiles.length})
                </div>
                <p className="mt-1 text-[11px] text-slate-500">.jsonl / .txt / .md / .csv</p>
                <input
                  type="file"
                  multiple
                  accept=".jsonl,.txt,.md,.csv,.json"
                  className="hidden"
                  onChange={(e) => setScriptFiles(Array.from(e.target.files ?? []))}
                />
              </label>

              <label className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-3 cursor-pointer hover:border-cyan-500/60 transition block">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                  <FileAudio className="h-4 w-4 text-emerald-400" />
                  通话录音 ({audioFiles.length})
                </div>
                <p className="mt-1 text-[11px] text-slate-500">.wav / .mp3 / .flac</p>
                <input
                  type="file"
                  multiple
                  accept=".wav,.mp3,.flac,.m4a"
                  className="hidden"
                  onChange={(e) => setAudioFiles(Array.from(e.target.files ?? []))}
                />
              </label>

              <label className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-3 cursor-pointer hover:border-cyan-500/60 transition block">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                  <Wrench className="h-4 w-4 text-violet-400" />
                  客户 Tools 定义 ({toolFiles.length})
                </div>
                <p className="mt-1 text-[11px] text-slate-500">OpenAPI .yaml / .json Tool Schema</p>
                <input
                  type="file"
                  multiple
                  accept=".yaml,.yml,.json"
                  className="hidden"
                  onChange={(e) => setToolFiles(Array.from(e.target.files ?? []))}
                />
              </label>

              <label className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-3 cursor-pointer hover:border-cyan-500/60 transition block">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                  <Sparkles className="h-4 w-4 text-amber-400" />
                  Mock 业务数据 ({mockFiles.length})
                </div>
                <p className="mt-1 text-[11px] text-slate-500">可选 mocks.json 用于离线集内测试</p>
                <input
                  type="file"
                  multiple
                  accept=".json"
                  className="hidden"
                  onChange={(e) => setMockFiles(Array.from(e.target.files ?? []))}
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span>初版策略:</span>
                <select
                  value={uploadProfile}
                  onChange={(e) => setUploadProfile(e.target.value as ProfileMode)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white"
                >
                  <option value="realistic_v0">realistic_v0</option>
                  <option value="polished">polished</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={uploadLoading}
                className="rounded-xl bg-violet-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 transition disabled:opacity-50"
              >
                {uploadLoading ? "正在接入并逆向生成..." : "上传并逆向生成坐席蓝图"}
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Existing Projects & Selected Summary */}
      {projects.length > 0 && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white">已接入项目列表 ({projects.length})</h2>
            {selectedMeta && currentBlueprint && (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-400">防剧透检查:</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-medium ${
                    currentSpoilerCheck?.passed !== false
                      ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                      : "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                  }`}
                >
                  {currentSpoilerCheck?.passed !== false
                    ? "通过 (0 泄露)"
                    : `发现 ${currentSpoilerCheck?.violations.length} 项泄露`}
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {projects.map((p) => {
              const selected = p.id === selectedProjectId;
              return (
                <div
                  key={p.id}
                  onClick={() => onSelectProject(p.id)}
                  className={`rounded-xl border p-4 cursor-pointer transition ${
                    selected
                      ? "border-cyan-500/60 bg-cyan-500/10"
                      : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-white">{p.name}</div>
                      <div className="font-mono text-[11px] text-slate-500">{p.id}</div>
                    </div>
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-cyan-300">
                      {p.profileMode}
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-slate-900/90 py-1.5">
                      <div className="text-xs font-bold text-white">{p.sourceSummary.totalCalls}</div>
                      <div className="text-[10px] text-slate-500">通话样本</div>
                    </div>
                    <div className="rounded-lg bg-slate-900/90 py-1.5">
                      <div className="text-xs font-bold text-emerald-300">{p.sourceSummary.audioCalls}</div>
                      <div className="text-[10px] text-slate-500">录音样本</div>
                    </div>
                    <div className="rounded-lg bg-slate-900/90 py-1.5">
                      <div className="text-xs font-bold text-violet-300">{p.sourceSummary.toolCount}</div>
                      <div className="text-[10px] text-slate-500">接入 Tools</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {currentBlueprint && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-200">
                  逆向生成的坐席拓扑预览 ({currentBlueprint.seats.length} 个坐席 ·{" "}
                  {currentBlueprint.evalCases.filter((c) => c.split === "optimize").length} optimize /{" "}
                  {currentBlueprint.evalCases.filter((c) => c.split === "guard").length} guard 集内用例)
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => onNavigateTab("studio")}
                    className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                  >
                    编辑坐席 Prompt & Tools
                  </button>
                  <button
                    onClick={() => onNavigateTab("eval")}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                  >
                    运行集内测试
                  </button>
                  <button
                    onClick={() => onNavigateTab("improve")}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
                  >
                    启动递归自改进
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                {currentBlueprint.seats.map((seat) => (
                  <div
                    key={seat.id}
                    className="rounded-lg border border-slate-800 bg-slate-900 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-white truncate">{seat.name}</span>
                      {seat.id === currentBlueprint.defaultSeatId && (
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] text-cyan-300">
                          入口
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">{seat.id}</div>
                    <p className="text-[11px] text-slate-400 line-clamp-2">{seat.description}</p>
                    <div className="pt-1 flex flex-wrap gap-1">
                      {seat.toolNames.map((t) => (
                        <span
                          key={t}
                          className="rounded bg-violet-500/15 border border-violet-500/25 px-1.5 py-0.5 font-mono text-[10px] text-violet-300"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
