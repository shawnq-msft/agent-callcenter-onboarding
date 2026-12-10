# Azure Voice Live 呼叫中心坐席接入与自进化工作台

一套基于 **坐席（Seat）+ Prompt + Tools** 架构的端到端工作流平台：从客户的历史通话记录（脚本或原始录音）与工具清单反向生成坐席划分、非脚本化四段式提示词和最小权限工具映射，利用 **Microsoft-Decision-1** 在对话过程中动态识别并切换坐席，基于 **Azure Voice Live (`gpt-realtime-2.1` + `zh-CN-Xiaoke:DragonHDFlashLatestNeural`)** 进行实时语音交互与集内测试，并通过 **递归自我改进 + Git PR 对比 + 人类确认灰度上线** 完成安全可控的生产发布。

## 核心默认技术栈

| 能力 | 默认配置 |
| --- | --- |
| 实时语音对话模型 | `gpt-realtime-2.1` (Azure Voice Live, `api-version=2026-07-15`) |
| 实时语音合成 (TTS) | `zh-CN-Xiaoke:DragonHDFlashLatestNeural` (`azure-standard` HDFlash) |
| 动态坐席路由模型 | `Microsoft-Decision-1`（支持配置为 `Microsoft-Decision-1.1`，并行输出 `active_seat` + `should_switch` + `needs_human_escalation` 校准概率） |
| 录音证据转写 | Azure AI Speech Fast Transcription (`api-version=2024-11-15`，支持 diarization / 双声道分离) |
| 认证模式 | 默认 Microsoft Entra ID (`DefaultAzureCredential` / `AzureCliCredential`)，兼容可选 API Key；未配置云端端点时自动启用确定性本地离线仿真引擎 |

## 架构概览

```text
通话脚本/录音 + Tools ──► packages/ingestion (SHA-256, ffprobe, L/R 相关系数, Fast Transcription)
                              │
                              ▼
                     packages/blueprint-generator (反向生成坐席划分 + 四段式非脚本 Prompt + 最小权限 Tools + 防泄题 Spoiler Check)
                              │
          ┌───────────────────┼───────────────────┐
          ▼                   ▼                   ▼
  packages/runtime      packages/eval       packages/improver
  (Decision-1 动态切席   (双会话/路由/真人录音   (根因诊断 -> 手术级 Patch
   + Voice Live 热切换    + 6分类 USD/min 计费   + Git Worktree PR
   + 24kHz 打断清空队列)  + 立体声重叠 QA        + Baseline vs PR A/B 对比)
                         + 16kHz SNR 18dB 后处理)
                                                  │
                                                  ▼
                                         packages/pr-manager
                                         (人工确认合并 -> 0% 不可变 Tag
                                          -> 人工确认 10%/50%/100% 灰度 & 一键回滚)
```

## Monorepo 目录结构

- `packages/shared`：核心 Zod Schema（Blueprint / Seat / Eval / PR / Canary）、6 分类 Token 精确计费、非脚本化防泄题（Spoiler Check）与否定语境安全护栏评估器。
- `packages/azure-clients`：Azure Voice Live (`@azure/ai-voicelive`)、`Microsoft-Decision-1`、`Azure Speech Fast Transcription`、`Foundry LLM` 客户端及完整离线仿真实现。
- `packages/ingestion`：通话脚本（JSON/Markdown/CSV/TXT）、原始音频（`ffprobe` + 双声道声学质量分析 + 转写）和 OpenAPI/JSON Tools 的统一解析与只读 Manifest 管理。
- `packages/blueprint-generator`：反向发现坐席拓扑、为每个坐席生成【身份与背景 / 可用工具 / 对话准则 / 交接与边界】四段式非脚本提示词、收敛最小权限工具并构建 `optimize`/`guard` 分层集内测试集。
- `packages/runtime`：`Decision-1` 动态坐席路由器（滞回防抖、短应答抑制、人工升级通道）、Voice Live 会话热切换编排器、24kHz PCM16 `SimulatedPlaybackQueue`（打断即无条件清空 + 延迟工具 `response.create` 防抢话竞态）及确定性 Mock Tool 执行器。
- `packages/eval`：三模式集内评测引擎（`dual-voicelive` / `routing-eval` / `human-recording`）、Pre-flight 费用预估、立体声重叠 QA（>=1.0s 告警）、16kHz 电话后处理（默认 SNR 18dB 白噪 + 办公室点击音）及 UTF-8 BOM `results.csv` 导出。
- `packages/pr-manager`：基于真实本地 Git 仓库与隔离 `git worktree` 的版本管理、Unified Diff 生成、Baseline vs PR A/B 对比报告，以及强人类门控的 PR 合并与 Canary 灰度控制器。
- `packages/improver`：递归自我改进控制器（诊断 → 生成提案 → 独立分支 PR → A/B 验证，严格不自动合并、不自动放量）。
- `apps/server`：Express 5 REST API、SSE 实时改进流、HTTP 206 Range 音频流接口及 `/ws/voice-session` 全双工 WebSocket 服务。
- `apps/web`：React 19 + Vite + Tailwind CSS 五视图工作台，集成浏览器 24kHz PCM16 `AudioWorklet` 实时采集与可打断播放。
- `fixtures/demo-callcenter`：内置新能源汽车呼叫中心演示样本（8 通多坐席真实感对话脚本、24kHz 模拟客户录音、8 个 OpenAPI 工具与确定性 Mock 数据）。

## 快速开始

### 1. 安装依赖与配置环境变量

```bash
npm install
copy .env.example .env
```

- **离线演示/本地开发**：默认 `RUNTIME_PROVIDER_MODE=auto`，未填写 Azure 端点时自动使用确定性离线引擎，零云端费用即可体验完整 5 步闭环（含 Demo 导入、实时语音模拟、集内测试、递归自改进 PR 与人类确认灰度上线）。
- **连接真实 Azure 服务**：在 `.env` 中填入 `AZURE_FOUNDRY_ENDPOINT` / `AZURE_VOICELIVE_ENDPOINT` / `AZURE_DECISION_ENDPOINT` 并确保本地已执行 `az login`（或填写对应 API Key）。

### 2. 编译与测试

```bash
npm run build
npm run typecheck
npm test
```

### 3. 启动前后端服务

在两个终端中分别启动后端（`http://127.0.0.1:3001`）与前端（`http://localhost:5173`）：

```bash
# 终端 1：启动后端 API + WebSocket 服务
npm run dev:server

# 终端 2：启动前端 Vite WebUI（已内置 /api 与 /ws 代理）
npm run dev:web
```

打开浏览器访问 `http://localhost:5173`，即可按 5 步导航完成全链路体验：
1. **01 项目接入向导**：一键加载新能源车呼叫中心演示项目（推荐先选 `realistic_v0` 初始基线以便直观观察自改进前后对比），或上传自定义通话脚本/录音与 Tools。
2. **02 坐席蓝图工作室**：可视化编辑坐席拓扑、四段式非脚本 Prompt、Decision-1 路由判据、最小权限 Tool 矩阵与阈值，支持直接保存或提交 Git PR。
3. **03 实时语音模拟台**：选择 `main`、灰度流量分流或任意未合并 PR 分支，通过 24kHz PCM16 麦克风或快捷话术实时体验坐席自动切换、一键打断（Barge-in）、Decision-1 概率条、Tool 调用与 6 分类 USD/min 计费。
4. **04 集内测试看板**：经 Pre-flight 费用预估确认后运行集内测试，查看坐席混淆矩阵、硬护栏明细、在线对比试听原始双声道录音与 16kHz 电话质检音频，并导出 UTF-8 BOM `results.csv`。
5. **05 递归自改进与灰度上线**：启动递归自改进并通过 SSE 实时观察诊断与 PR 生成，逐项对比 Baseline vs PR 指标与 Git Diff，在模拟台试驾 PR 后人工确认合并生成 `0%` 不可变 Tag，再经人工确认完成 `10% → 50% → 100%` 灰度放量或一键回滚并导出生产配置。
