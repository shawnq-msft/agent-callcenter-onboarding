import { EventEmitter } from "node:events";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  FoundryLlmClient,
  loadAzureClientsConfig,
  shouldUseLiveAzure
} from "@cc-onboarding/azure-clients";
import {
  generateCallCenterBlueprint,
  type BaselineProfileMode
} from "@cc-onboarding/blueprint-generator";
import {
  estimateEvalMatrixCost,
  runEvalSuite,
  type EvalMode,
  type PreflightEstimate
} from "@cc-onboarding/eval";
import {
  runRecursiveImprovement,
  type ImprovementEvent
} from "@cc-onboarding/improver";
import {
  ingestDirectoryDataset,
  parseToolsFile,
  type IngestedDataset
} from "@cc-onboarding/ingestion";
import {
  BlueprintPRManager,
  formatPRComparisonMarkdown,
  writeBlueprintTree
} from "@cc-onboarding/pr-manager";
import { CanaryRolloutManager } from "@cc-onboarding/runtime";
import {
  BlueprintSchema,
  DEFAULTS,
  runBlueprintSpoilerCheck,
  type Blueprint,
  type CanaryRolloutState,
  type EvalRunSummary,
  type ImprovementJob,
  type PRRecord,
  type SpoilerCheckReport,
  type ToolSpec
} from "@cc-onboarding/shared";

export interface ProjectMetadata {
  id: string;
  name: string;
  domain: string;
  description: string;
  profileMode: BaselineProfileMode;
  createdAt: string;
  updatedAt: string;
  sourceSummary: {
    totalCalls: number;
    scriptCalls: number;
    audioCalls: number;
    toolCount: number;
    sourceKind: "demo" | "upload";
    warnings: string[];
  };
}

export interface ImprovementJobHandle {
  job: ImprovementJob;
  events: ImprovementEvent[];
  emitter: EventEmitter;
}

export interface UploadedInputFile {
  originalName: string;
  buffer: Buffer;
}

function slugifyProjectId(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = Date.now().toString(36).slice(-5);
  return `${ascii || "callcenter"}-${suffix}`;
}

export class ProjectWorkspaceStore {
  readonly dataDir: string;
  readonly demoFixturesDir: string;
  readonly prManager: BlueprintPRManager;

  private readonly jobs = new Map<string, ImprovementJobHandle>();
  private readonly canaryManagers = new Map<string, CanaryRolloutManager>();

  constructor(options: { dataDir: string; demoFixturesDir: string }) {
    this.dataDir = path.resolve(options.dataDir);
    this.demoFixturesDir = path.resolve(options.demoFixturesDir);
    this.prManager = new BlueprintPRManager({ rootDataDir: this.dataDir });
  }

  private getProjectMetaDir(projectId: string): string {
    return path.join(this.dataDir, "projects", projectId);
  }

  private getProjectMetaPath(projectId: string): string {
    return path.join(this.getProjectMetaDir(projectId), "project.json");
  }

  getRunsDir(projectId: string): string {
    return path.join(this.dataDir, "runs", projectId);
  }

  getCanaryManager(projectId: string): CanaryRolloutManager {
    let mgr = this.canaryManagers.get(projectId);
    if (!mgr) {
      mgr = new CanaryRolloutManager({
        projectDir: this.getProjectMetaDir(projectId)
      });
      this.canaryManagers.set(projectId, mgr);
    }
    return mgr;
  }

  private async saveProjectMeta(meta: ProjectMetadata): Promise<void> {
    const dir = this.getProjectMetaDir(meta.id);
    await mkdir(dir, { recursive: true });
    await writeFile(this.getProjectMetaPath(meta.id), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  }

  async listProjects(): Promise<ProjectMetadata[]> {
    const projectsRoot = path.join(this.dataDir, "projects");
    try {
      const entries = await readdir(projectsRoot, { withFileTypes: true });
      const results: ProjectMetadata[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const raw = await readFile(path.join(projectsRoot, entry.name, "project.json"), "utf8");
          results.push(JSON.parse(raw) as ProjectMetadata);
        } catch {
          // skip incomplete project dir
        }
      }
      return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch {
      return [];
    }
  }

  async getProjectMeta(projectId: string): Promise<ProjectMetadata> {
    const raw = await readFile(this.getProjectMetaPath(projectId), "utf8");
    return JSON.parse(raw) as ProjectMetadata;
  }

  async getProjectOverview(projectId: string): Promise<{
    project: ProjectMetadata;
    blueprint: Blueprint;
    spoilerCheck: SpoilerCheckReport;
    canary: CanaryRolloutState;
    prs: PRRecord[];
    evalRuns: EvalRunSummary[];
    activeJobs: ImprovementJob[];
  }> {
    const project = await this.getProjectMeta(projectId);
    const blueprint = await this.prManager.readMainBlueprint(projectId);
    const spoilerCheck = runBlueprintSpoilerCheck(blueprint);
    const canary = await this.getCanaryManager(projectId).getState();
    const prs = await this.prManager.listPRs(projectId);
    const evalRuns = await this.listEvalRuns(projectId);
    const activeJobs = this.listImprovementJobs(projectId);

    return {
      project,
      blueprint,
      spoilerCheck,
      canary,
      prs,
      evalRuns,
      activeJobs
    };
  }

  async bootstrapDemoProject(options?: {
    projectId?: string;
    projectName?: string;
    profileMode?: BaselineProfileMode;
    forceReset?: boolean;
  }): Promise<{
    project: ProjectMetadata;
    blueprint: Blueprint;
    spoilerCheck: SpoilerCheckReport;
    canary: CanaryRolloutState;
    ingested: {
      totalCalls: number;
      scriptCalls: number;
      audioCalls: number;
      toolCount: number;
      warnings: string[];
    };
  }> {
    const profileMode = options?.profileMode ?? "realistic_v0";
    const projectId =
      options?.projectId ??
      (profileMode === "polished" ? "demo-auto-polished" : "demo-auto-callcenter");

    if (!options?.forceReset) {
      try {
        const existing = await this.getProjectMeta(projectId);
        const blueprint = await this.prManager.readMainBlueprint(projectId);
        const canary = await this.getCanaryManager(projectId).getState();
        return {
          project: existing,
          blueprint,
          spoilerCheck: runBlueprintSpoilerCheck(blueprint),
          canary,
          ingested: {
            totalCalls: existing.sourceSummary.totalCalls,
            scriptCalls: existing.sourceSummary.scriptCalls,
            audioCalls: existing.sourceSummary.audioCalls,
            toolCount: existing.sourceSummary.toolCount,
            warnings: existing.sourceSummary.warnings
          }
        };
      } catch {
        // Proceed to initialize fresh demo project
      }
    }

    const clipsDir = path.join(this.dataDir, "clips", projectId);
    const dataset = await ingestDirectoryDataset({
      datasetDir: this.demoFixturesDir,
      clipsOutputDir: clipsDir,
      includeAudio: true
    });

    return this.initializeProjectFromDataset({
      projectId,
      projectName: options?.projectName ?? "星辰智行汽车客服中心（Demo）",
      dataset,
      profileMode,
      sourceKind: "demo"
    });
  }

  async createProjectFromUpload(options: {
    projectName: string;
    files: UploadedInputFile[];
    inlineScripts?: Array<{ filename: string; content: string }>;
    toolsJson?: string;
    profileMode?: BaselineProfileMode;
    useLiveLlm?: boolean;
  }): Promise<{
    project: ProjectMetadata;
    blueprint: Blueprint;
    spoilerCheck: SpoilerCheckReport;
    canary: CanaryRolloutState;
    ingested: {
      totalCalls: number;
      scriptCalls: number;
      audioCalls: number;
      toolCount: number;
      warnings: string[];
    };
  }> {
    const projectId = slugifyProjectId(options.projectName);
    const uploadDir = path.join(this.dataDir, "uploads", projectId);
    const scriptsDir = path.join(uploadDir, "scripts");
    const audioDir = path.join(uploadDir, "audio");
    const toolsDir = path.join(uploadDir, "tools");
    await mkdir(scriptsDir, { recursive: true });
    await mkdir(audioDir, { recursive: true });
    await mkdir(toolsDir, { recursive: true });

    const audioExts = new Set([".wav", ".mp3", ".m4a", ".flac", ".ogg", ".webm"]);
    let hasToolsFile = false;

    for (const file of options.files) {
      const safeName = path.basename(file.originalName).replace(/[^\w.\-\u4e00-\u9fa5]/g, "_");
      const ext = path.extname(safeName).toLowerCase();
      const lower = safeName.toLowerCase();
      if (
        lower === "mocks.json" ||
        ext === ".yaml" ||
        ext === ".yml" ||
        (lower.includes("tool") && ext === ".json")
      ) {
        await writeFile(path.join(toolsDir, safeName), file.buffer);
        if (lower !== "mocks.json") hasToolsFile = true;
      } else if (audioExts.has(ext)) {
        await writeFile(path.join(audioDir, safeName), file.buffer);
      } else {
        await writeFile(path.join(scriptsDir, safeName), file.buffer);
      }
    }

    for (const script of options.inlineScripts ?? []) {
      const safeName = path.basename(script.filename || "script.json");
      await writeFile(path.join(scriptsDir, safeName), script.content, "utf8");
    }

    if (options.toolsJson && options.toolsJson.trim().length > 0) {
      await writeFile(path.join(toolsDir, "tools.json"), options.toolsJson, "utf8");
      hasToolsFile = true;
    }

    // If user uploaded scripts/audio without a tools file, copy demo OpenAPI + mocks as starter template
    if (!hasToolsFile) {
      try {
        const defaultOpenApi = await readFile(
          path.join(this.demoFixturesDir, "tools", "openapi.yaml"),
          "utf8"
        );
        await writeFile(path.join(toolsDir, "openapi.yaml"), defaultOpenApi, "utf8");
        const defaultMocks = await readFile(
          path.join(this.demoFixturesDir, "tools", "mocks.json"),
          "utf8"
        );
        await writeFile(path.join(toolsDir, "mocks.json"), defaultMocks, "utf8");
      } catch {
        // Proceed with empty tools list
      }
    }

    const clipsDir = path.join(this.dataDir, "clips", projectId);
    const dataset = await ingestDirectoryDataset({
      datasetDir: uploadDir,
      clipsOutputDir: clipsDir,
      includeAudio: true
    });

    if (dataset.calls.length === 0) {
      throw new Error(
        "未在上传文件中解析出有效通话脚本或音频记录。请上传 .json / .jsonl / .txt / .csv 脚本或 .wav/.mp3 录音文件。"
      );
    }

    return this.initializeProjectFromDataset({
      projectId,
      projectName: options.projectName,
      dataset,
      profileMode: options.profileMode ?? "realistic_v0",
      sourceKind: "upload",
      useLiveLlm: options.useLiveLlm
    });
  }

  private async initializeProjectFromDataset(options: {
    projectId: string;
    projectName: string;
    dataset: IngestedDataset;
    profileMode: BaselineProfileMode;
    sourceKind: "demo" | "upload";
    useLiveLlm?: boolean;
  }) {
    const azureCfg = loadAzureClientsConfig();
    const llmClient =
      options.useLiveLlm && shouldUseLiveAzure(azureCfg.providerMode, azureCfg.llmEndpoint)
        ? new FoundryLlmClient({ config: azureCfg })
        : undefined;

    const generated = await generateCallCenterBlueprint({
      projectId: options.projectId,
      projectName: options.projectName,
      calls: options.dataset.calls,
      tools: options.dataset.tools,
      profileMode: options.profileMode,
      llmClient
    });

    const repoInit = await this.prManager.initProjectRepo(options.projectId, generated.blueprint);
    const canaryMgr = this.getCanaryManager(options.projectId);
    const canary = await canaryMgr.init({
      projectId: options.projectId,
      initialTag: repoInit.versionTag,
      initialCommitSha: repoInit.commitSha,
      actor: "onboarding-wizard",
      notes: `Reverse-engineered baseline (${options.profileMode}) from ${options.dataset.calls.length} calls`
    });

    const now = new Date().toISOString();
    const scriptCalls = options.dataset.calls.filter((c) => c.sourceType === "script").length;
    const audioCalls = options.dataset.calls.filter((c) => c.sourceType === "audio").length;
    const warnings = options.dataset.calls
      .filter((c) => c.audioEvidence)
      .map(
        (c) =>
          `${c.callId}: ${c.audioEvidence!.acousticTag} (${c.audioEvidence!.channelSeparation}, ${c.audioEvidence!.sampleRateHz}Hz)`
      );

    const project: ProjectMetadata = {
      id: options.projectId,
      name: generated.blueprint.name,
      domain: generated.blueprint.domain,
      description: generated.blueprint.description,
      profileMode: options.profileMode,
      createdAt: now,
      updatedAt: now,
      sourceSummary: {
        totalCalls: options.dataset.calls.length,
        scriptCalls,
        audioCalls,
        toolCount: options.dataset.tools.length,
        sourceKind: options.sourceKind,
        warnings
      }
    };
    await this.saveProjectMeta(project);

    return {
      project,
      blueprint: generated.blueprint,
      spoilerCheck: generated.spoilerCheck,
      canary,
      ingested: {
        totalCalls: options.dataset.calls.length,
        scriptCalls,
        audioCalls,
        toolCount: options.dataset.tools.length,
        warnings
      }
    };
  }

  async updateBlueprint(
    projectId: string,
    rawBlueprint: unknown,
    options?: {
      actor?: string;
      createPR?: boolean;
      prTitle?: string;
      prDescription?: string;
      allowSpoilerOverride?: boolean;
    }
  ): Promise<{
    blueprint: Blueprint;
    spoilerCheck: SpoilerCheckReport;
    pr?: PRRecord;
    versionTag?: string;
    commitSha?: string;
  }> {
    const parsed = BlueprintSchema.parse({
      ...(rawBlueprint as Record<string, unknown>),
      id: projectId,
      updatedAt: new Date().toISOString()
    });
    const spoilerCheck = runBlueprintSpoilerCheck(parsed);
    if (!spoilerCheck.passed && !options?.allowSpoilerOverride) {
      throw new Error(
        `剧透与脚本化校验未通过：${spoilerCheck.violations
          .map((v) => `[${v.seatId}] ${v.detail}`)
          .join("；")}`
      );
    }

    if (options?.createPR) {
      const pr = await this.prManager.createPR({
        projectId,
        title: options.prTitle ?? `手动编辑蓝图 (${new Date().toLocaleTimeString("zh-CN")})`,
        description:
          options.prDescription ?? `由 ${options.actor ?? "WebUI 用户"} 在蓝图编辑器中提交的变更 PR。`,
        candidateBlueprint: parsed,
        spoilerCheckPassed: spoilerCheck.passed
      });
      return { blueprint: parsed, spoilerCheck, pr };
    }

    // Direct commit to main + register release version
    const repoInit = await this.prManager.initProjectRepo(projectId, parsed);
    await this.getCanaryManager(projectId).registerReleaseVersion({
      tag: repoInit.versionTag,
      commitSha: repoInit.commitSha,
      createdAt: new Date().toISOString(),
      notes: `Manual update by ${options?.actor ?? "WebUI 用户"}`
    });

    const meta = await this.getProjectMeta(projectId);
    meta.name = parsed.name;
    meta.description = parsed.description;
    meta.updatedAt = new Date().toISOString();
    await this.saveProjectMeta(meta);

    return {
      blueprint: parsed,
      spoilerCheck,
      versionTag: repoInit.versionTag,
      commitSha: repoInit.commitSha
    };
  }

  async estimateEval(
    projectId: string,
    options?: {
      gitRef?: string;
      mode?: EvalMode;
      repeats?: number;
      splitFilter?: "all" | "optimize" | "guard";
    }
  ): Promise<PreflightEstimate> {
    const blueprint = options?.gitRef
      ? await this.prManager.readBlueprintAtRef(projectId, options.gitRef)
      : await this.prManager.readMainBlueprint(projectId);

    const cases =
      !options?.splitFilter || options.splitFilter === "all"
        ? blueprint.evalCases
        : blueprint.evalCases.filter((c) => c.split === options.splitFilter);

    const azureCfg = loadAzureClientsConfig();
    const providerMode = shouldUseLiveAzure(azureCfg.providerMode, azureCfg.voiceliveEndpoint)
      ? "azure"
      : "offline";

    return estimateEvalMatrixCost({
      blueprint,
      cases,
      repeats: options?.repeats ?? 1,
      mode: options?.mode ?? "dual-voicelive",
      providerMode
    });
  }

  async executeEval(
    projectId: string,
    options?: {
      gitRef?: string;
      mode?: EvalMode;
      repeats?: number;
      concurrency?: number;
      splitFilter?: "all" | "optimize" | "guard";
      forceOffline?: boolean;
      postProcessAudio?: boolean;
      postProcessSnrDb?: number;
    }
  ): Promise<EvalRunSummary> {
    const gitRef = options?.gitRef ?? "main";
    const runsDir = this.getRunsDir(projectId);

    const runWithBlueprint = async (bp: Blueprint) =>
      runEvalSuite({
        blueprint: bp,
        mode: options?.mode ?? "dual-voicelive",
        repeats: options?.repeats ?? 1,
        concurrency: options?.concurrency ?? 2,
        splitFilter: options?.splitFilter ?? "all",
        forceOffline: options?.forceOffline ?? true,
        runsDir,
        blueprintRef: gitRef,
        runSmokeGate: false,
        postProcessAudio: options?.postProcessAudio ?? true,
        postProcessSnrDb: options?.postProcessSnrDb ?? DEFAULTS.DEFAULT_SNR_DB
      });

    if (gitRef === "main") {
      const bp = await this.prManager.readMainBlueprint(projectId);
      return runWithBlueprint(bp);
    }

    return this.prManager.withWorktree(projectId, gitRef, async (_wtDir, bp) =>
      runWithBlueprint(bp)
    );
  }

  async listEvalRuns(projectId: string): Promise<EvalRunSummary[]> {
    const runsDir = this.getRunsDir(projectId);
    try {
      const entries = await readdir(runsDir, { withFileTypes: true });
      const runs: EvalRunSummary[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const raw = await readFile(path.join(runsDir, entry.name, "summary.json"), "utf8");
          runs.push(JSON.parse(raw) as EvalRunSummary);
        } catch {
          // skip incomplete run dir
        }
      }
      return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch {
      return [];
    }
  }

  async getEvalRun(projectId: string, runId: string): Promise<EvalRunSummary> {
    const safeRunId = path.basename(runId);
    const raw = await readFile(
      path.join(this.getRunsDir(projectId), safeRunId, "summary.json"),
      "utf8"
    );
    return JSON.parse(raw) as EvalRunSummary;
  }

  async resolveEvalArtifactPath(
    projectId: string,
    runId: string,
    relativePath: string
  ): Promise<string> {
    const safeRunId = path.basename(runId);
    const runRoot = path.resolve(this.getRunsDir(projectId), safeRunId);
    const cleaned = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    const resolved = path.resolve(runRoot, cleaned);
    if (!resolved.startsWith(runRoot + path.sep) && resolved !== runRoot) {
      throw new Error("Invalid artifact path.");
    }
    const info = await stat(resolved);
    if (!info.isFile()) {
      throw new Error("Artifact is not a file.");
    }
    return resolved;
  }

  startImprovementJob(
    projectId: string,
    options?: {
      maxIterations?: number;
      targetPassRate?: number;
      maxBudgetUsd?: number;
      evalMode?: EvalMode;
      repeats?: number;
      forceOffline?: boolean;
      useLiveLlm?: boolean;
    }
  ): ImprovementJobHandle {
    const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();
    const evalMode: EvalMode = options?.evalMode ?? "dual-voicelive";
    const initialJob: ImprovementJob = {
      jobId,
      projectId,
      status: "running",
      evalMode,
      maxIterations: options?.maxIterations ?? 3,
      targetPassRate: options?.targetPassRate ?? 0.95,
      minDeltaPassRate: 0.01,
      maxBudgetUsd: options?.maxBudgetUsd ?? 2.0,
      spentUsd: 0,
      createdAt: now,
      updatedAt: now,
      iterations: []
    };

    const handle: ImprovementJobHandle = {
      job: initialJob,
      events: [],
      emitter: new EventEmitter()
    };
    this.jobs.set(jobId, handle);

    const azureCfg = loadAzureClientsConfig();
    const llmClient =
      options?.useLiveLlm && shouldUseLiveAzure(azureCfg.providerMode, azureCfg.llmEndpoint)
        ? new FoundryLlmClient({ config: azureCfg })
        : undefined;
    const providerMode =
      options?.forceOffline === false &&
      shouldUseLiveAzure(azureCfg.providerMode, azureCfg.voiceliveEndpoint)
        ? "azure"
        : "offline";

    void runRecursiveImprovement({
      projectId,
      prManager: this.prManager,
      runsDir: this.getRunsDir(projectId),
      maxIterations: initialJob.maxIterations,
      targetPassRate: initialJob.targetPassRate,
      minDeltaPassRate: initialJob.minDeltaPassRate,
      maxBudgetUsd: initialJob.maxBudgetUsd,
      evalMode,
      repeats: options?.repeats ?? 1,
      providerMode,
      llmClient,
      onEvent: (event) => {
        handle.events.push(event);
        handle.job.updatedAt = new Date().toISOString();
        if (event.type === "baseline_evaluated") {
          handle.job.baselineRunId = event.summary.runId;
          handle.job.spentUsd += event.summary.agentTotalUsd + event.summary.simulatorTotalUsd;
        } else if (event.type === "pr_compared") {
          const existingIdx = handle.job.iterations.findIndex(
            (it) => it.iteration === event.iteration
          );
          const item = {
            iteration: event.iteration,
            prId: event.pr.prId,
            proposalTitle: event.pr.title,
            baselinePassRate: event.comparison.metrics.passRate.baseline,
            candidatePassRate: event.comparison.metrics.passRate.candidate,
            deltaPassRate: event.comparison.metrics.passRate.delta,
            acceptedAsNextBase: event.acceptedAsNextBase,
            reason: event.reason
          };
          if (existingIdx >= 0) {
            handle.job.iterations[existingIdx] = item;
          } else {
            handle.job.iterations.push(item);
          }
          if (event.acceptedAsNextBase) {
            handle.job.bestPrId = event.pr.prId;
          }
        }
        handle.emitter.emit("event", event);
      }
    })
      .then((result) => {
        handle.job = {
          ...result.job,
          jobId
        };
        handle.emitter.emit("done", handle.job);
      })
      .catch((err) => {
        handle.job.status = "failed";
        handle.job.stopReason = err instanceof Error ? err.message : String(err);
        handle.job.updatedAt = new Date().toISOString();
        const errEvt: ImprovementEvent = {
          type: "job_finished",
          job: handle.job,
          bestPrId: handle.job.bestPrId
        };
        handle.events.push(errEvt);
        handle.emitter.emit("event", errEvt);
        handle.emitter.emit("done", handle.job);
      });

    return handle;
  }

  getImprovementJob(jobId: string): ImprovementJobHandle | undefined {
    return this.jobs.get(jobId);
  }

  listImprovementJobs(projectId: string): ImprovementJob[] {
    return [...this.jobs.values()]
      .map((h) => h.job)
      .filter((j) => j.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getPRDetail(projectId: string, prId: string): Promise<{
    pr: PRRecord;
    comparisonMarkdown: string | null;
    candidateBlueprint: Blueprint | null;
  }> {
    const pr = await this.prManager.getPR(projectId, prId);
    const comparisonMarkdown = pr.comparison
      ? formatPRComparisonMarkdown(pr, pr.comparison)
      : null;

    let candidateBlueprint: Blueprint | null = null;
    try {
      candidateBlueprint = await this.prManager.readBlueprintAtRef(projectId, pr.headCommitSha);
    } catch {
      candidateBlueprint = null;
    }
    return { pr, comparisonMarkdown, candidateBlueprint };
  }

  async mergePRWithHumanConfirmation(
    projectId: string,
    prId: string,
    options: {
      approvedBy: string;
      note?: string;
      forceOverrideHardBlockers?: boolean;
    }
  ): Promise<{
    pr: PRRecord;
    mergedCommit: string;
    releaseTag: string;
    canary: CanaryRolloutState;
  }> {
    const merged = await this.prManager.mergePR({
      projectId,
      prId,
      approvedBy: options.approvedBy,
      note: options.note,
      forceOverrideHardBlockers: options.forceOverrideHardBlockers
    });

    // Register immutable release tag for canary rollout — NEVER auto-starts canary!
    const canary = await this.getCanaryManager(projectId).registerReleaseVersion({
      tag: merged.releaseTag,
      commitSha: merged.mergedCommit,
      prId: merged.pr.prId,
      createdAt: new Date().toISOString(),
      notes: `${merged.pr.title} (merged by ${options.approvedBy})`
    });

    return {
      ...merged,
      canary
    };
  }

  async resolveBlueprintForSession(options: {
    projectId: string;
    gitRef?: string;
    useCanary?: boolean;
    sessionId: string;
  }): Promise<{
    blueprint: Blueprint;
    variant: "stable" | "canary" | "preview_ref";
    versionTag: string;
    bucketPercent?: number;
  }> {
    if (options.gitRef) {
      const blueprint = await this.prManager.readBlueprintAtRef(options.projectId, options.gitRef);
      return {
        blueprint,
        variant: "preview_ref",
        versionTag: options.gitRef
      };
    }

    if (options.useCanary) {
      const canaryMgr = this.getCanaryManager(options.projectId);
      const selection = await canaryMgr.selectVariant(options.sessionId);
      let blueprint: Blueprint;
      try {
        blueprint = await this.prManager.readBlueprintAtRef(
          options.projectId,
          selection.version.tag
        );
      } catch {
        blueprint = await this.prManager.readMainBlueprint(options.projectId);
      }
      return {
        blueprint,
        variant: selection.variant,
        versionTag: selection.version.tag,
        bucketPercent: selection.bucketPercent
      };
    }

    const blueprint = await this.prManager.readMainBlueprint(options.projectId);
    const state = await this.getCanaryManager(options.projectId).loadIfExists();
    return {
      blueprint,
      variant: "stable",
      versionTag: state?.stableVersion.tag ?? blueprint.version
    };
  }
}

export async function exportToolsSample(demoFixturesDir: string): Promise<ToolSpec[]> {
  return parseToolsFile(
    path.join(demoFixturesDir, "tools", "openapi.yaml"),
    path.join(demoFixturesDir, "tools", "mocks.json")
  );
}

export { writeBlueprintTree };
