import {
  AudioWaveform,
  ClipboardCheck,
  GitPullRequest,
  Layers,
  UploadCloud
} from "lucide-react";

export type NavTab = "onboarding" | "studio" | "simulator" | "eval" | "improve";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  openPrCount: number;
  canaryWeightPercent: number;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  step: string;
  label: string;
  desc: string;
  icon: typeof UploadCloud;
}> = [
  {
    id: "onboarding",
    step: "01",
    label: "项目接入向导",
    desc: "通话记录/录音 + Tools 逆向生成坐席",
    icon: UploadCloud
  },
  {
    id: "studio",
    step: "02",
    label: "坐席蓝图工作室",
    desc: "坐席划分 · 4段式Prompt · 最小权限Tools",
    icon: Layers
  },
  {
    id: "simulator",
    step: "03",
    label: "实时语音模拟体验",
    desc: "Voice Live + Decision-1 热切换试驾",
    icon: AudioWaveform
  },
  {
    id: "eval",
    step: "04",
    label: "集内测试与音频质检",
    desc: "3模式评估 · 重叠QA · 16kHz播放 · USD/min",
    icon: ClipboardCheck
  },
  {
    id: "improve",
    step: "05",
    label: "递归自改进与灰度上线",
    desc: "PR Diff对比 · 人类确认合并 · 灰度放量",
    icon: GitPullRequest
  }
];

export function Sidebar({
  activeTab,
  onSelectTab,
  openPrCount,
  canaryWeightPercent
}: SidebarProps) {
  return (
    <aside className="w-64 shrink-0 border-r border-slate-800 bg-slate-950/95 flex flex-col">
      <div className="px-5 py-5 border-b border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-blue-600 text-white font-bold shadow-lg shadow-cyan-500/20">
            VL
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-white">Voice Live 坐席工坊</div>
            <div className="text-[11px] text-cyan-400">Seat + Prompt + Tools</div>
          </div>
        </div>
      </div>

      <nav className="flex-1 p-3 space-y-1.5 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
              className={`w-full text-left rounded-xl px-3.5 py-3 transition flex items-start gap-3 border ${
                active
                  ? "bg-cyan-500/12 border-cyan-500/40 text-white shadow-sm"
                  : "border-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
              }`}
            >
              <div
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                  active ? "bg-cyan-500/20 text-cyan-300" : "bg-slate-900 text-slate-500"
                }`}
              >
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">
                    <span className="mr-1 font-mono text-[10px] opacity-60">{item.step}</span>
                    {item.label}
                  </span>
                  {item.id === "improve" && openPrCount > 0 && (
                    <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                      {openPrCount} PR
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-slate-500 line-clamp-2">
                  {item.desc}
                </p>
              </div>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-800 space-y-2 text-[11px]">
        <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3 space-y-1.5">
          <div className="text-slate-400 font-medium">默认核心引擎</div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500">Agent</span>
            <span className="font-mono text-cyan-300">gpt-realtime-2.1</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500">TTS</span>
            <span className="font-mono text-emerald-300">Xiaoke HDFlash</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-500">坐席路由</span>
            <span className="font-mono text-violet-300">Decision-1</span>
          </div>
          <div className="flex items-center justify-between pt-1 border-t border-slate-800">
            <span className="text-slate-500">灰度流量</span>
            <span
              className={`font-mono font-semibold ${
                canaryWeightPercent > 0 ? "text-amber-300" : "text-slate-400"
              }`}
            >
              {canaryWeightPercent > 0 ? `Canary ${canaryWeightPercent}%` : "Stable 100%"}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}
