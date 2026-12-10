import type {
  Blueprint,
  CanaryRolloutState,
  EvalMode,
  EvalRunSummary,
  HealthResponse,
  ImprovementEvent,
  ImprovementJob,
  PRRecord,
  PreflightEstimate,
  ProfileMode,
  ProjectMetadata,
  RoutingMode,
  SpoilerCheckReport
} from "./types";

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers ?? {})
    },
    ...init
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { error: text };
  }
  if (!res.ok) {
    const errObj = parsed as { error?: string } | null;
    throw new Error(errObj?.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return parsed as T;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return jsonFetch("/api/health");
  },

  listProjects(): Promise<{ projects: ProjectMetadata[] }> {
    return jsonFetch("/api/projects");
  },

  createDemoProject(body: {
    projectId?: string;
    profileMode?: ProfileMode;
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
    return jsonFetch("/api/projects/demo", {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  onboardProject(formData: FormData): Promise<{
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
    return jsonFetch("/api/projects/onboard", {
      method: "POST",
      body: formData
    });
  },

  getProject(projectId: string): Promise<{
    project: ProjectMetadata;
    blueprint: Blueprint;
    spoilerCheck: SpoilerCheckReport;
    canary: CanaryRolloutState;
    prs: PRRecord[];
    evalRuns: EvalRunSummary[];
    activeJobs: ImprovementJob[];
  }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}`);
  },

  getBlueprint(
    projectId: string,
    ref?: string
  ): Promise<{ ref: string; blueprint: Blueprint; spoilerCheck: SpoilerCheckReport }> {
    const qs = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/blueprint${qs}`);
  },

  saveBlueprint(
    projectId: string,
    body: {
      blueprint: Blueprint;
      createPR?: boolean;
      prTitle?: string;
      prDescription?: string;
      actor?: string;
    }
  ): Promise<{
    blueprint: Blueprint;
    spoilerCheck: SpoilerCheckReport;
    pr?: PRRecord;
    versionTag?: string;
    commitSha?: string;
  }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/blueprint`, {
      method: "PUT",
      body: JSON.stringify(body)
    });
  },

  estimateEval(
    projectId: string,
    body: {
      gitRef?: string;
      mode?: EvalMode;
      repeats?: number;
      splitFilter?: "all" | "optimize" | "guard";
    }
  ): Promise<{ estimate: PreflightEstimate }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/eval/estimate`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  runEval(
    projectId: string,
    body: {
      gitRef?: string;
      mode?: EvalMode;
      repeats?: number;
      concurrency?: number;
      splitFilter?: "all" | "optimize" | "guard";
      forceOffline?: boolean;
      postProcessAudio?: boolean;
      postProcessSnrDb?: number;
    }
  ): Promise<{ summary: EvalRunSummary }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/eval/run`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  listEvalRuns(projectId: string): Promise<{ runs: EvalRunSummary[] }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/eval/runs`);
  },

  getEvalRun(projectId: string, runId: string): Promise<{ summary: EvalRunSummary }> {
    return jsonFetch(
      `/api/projects/${encodeURIComponent(projectId)}/eval/runs/${encodeURIComponent(runId)}`
    );
  },

  getEvalCsvUrl(projectId: string, runId: string): string {
    return `/api/projects/${encodeURIComponent(projectId)}/eval/runs/${encodeURIComponent(runId)}/file?path=results.csv`;
  },

  getEvalFileUrl(projectId: string, runId: string, relativePath: string): string {
    return `/api/projects/${encodeURIComponent(projectId)}/eval/runs/${encodeURIComponent(runId)}/file?path=${encodeURIComponent(relativePath)}`;
  },

  startImproveJob(
    projectId: string,
    body: {
      maxIterations?: number;
      targetPassRate?: number;
      maxBudgetUsd?: number;
      evalMode?: EvalMode;
      repeats?: number;
      forceOffline?: boolean;
      useLiveLlm?: boolean;
    }
  ): Promise<{ job: ImprovementJob }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/improve/start`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  listImproveJobs(projectId: string): Promise<{ jobs: ImprovementJob[] }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/improve/jobs`);
  },

  getImproveJob(
    projectId: string,
    jobId: string
  ): Promise<{ job: ImprovementJob; events: ImprovementEvent[] }> {
    return jsonFetch(
      `/api/projects/${encodeURIComponent(projectId)}/improve/jobs/${encodeURIComponent(jobId)}`
    );
  },

  subscribeImproveEvents(
    projectId: string,
    jobId: string,
    handlers: {
      onEvent: (evt: ImprovementEvent) => void;
      onDone: (job: ImprovementJob) => void;
      onError?: () => void;
    }
  ): () => void {
    const url = `/api/projects/${encodeURIComponent(projectId)}/improve/jobs/${encodeURIComponent(jobId)}/stream`;
    const es = new EventSource(url);
    es.addEventListener("improvement", (ev) => {
      try {
        handlers.onEvent(JSON.parse((ev as MessageEvent).data) as ImprovementEvent);
      } catch {
        // ignore parse errors
      }
    });
    es.addEventListener("done", (ev) => {
      try {
        handlers.onDone(JSON.parse((ev as MessageEvent).data) as ImprovementJob);
      } finally {
        es.close();
      }
    });
    es.onerror = () => {
      handlers.onError?.();
      es.close();
    };
    return () => es.close();
  },

  listPRs(projectId: string): Promise<{ prs: PRRecord[] }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/prs`);
  },

  getPRDetail(
    projectId: string,
    prId: string
  ): Promise<{
    pr: PRRecord;
    comparisonMarkdown: string | null;
    candidateBlueprint: Blueprint | null;
  }> {
    return jsonFetch(
      `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}`
    );
  },

  mergePR(
    projectId: string,
    prId: string,
    body: { approvedBy: string; note?: string; forceOverrideHardBlockers?: boolean }
  ): Promise<{ pr: PRRecord; mergedCommit: string; releaseTag: string; canary: CanaryRolloutState }> {
    return jsonFetch(
      `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/merge`,
      {
        method: "POST",
        body: JSON.stringify(body)
      }
    );
  },

  rejectPR(
    projectId: string,
    prId: string,
    body: { rejectedBy?: string; reason?: string }
  ): Promise<{ pr: PRRecord }> {
    return jsonFetch(
      `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/reject`,
      {
        method: "POST",
        body: JSON.stringify(body)
      }
    );
  },

  getCanaryState(projectId: string): Promise<{ canary: CanaryRolloutState; tags: string[] }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/canary`);
  },

  startCanary(
    projectId: string,
    body: { canaryTag: string; weightPercent: number; actor: string; note?: string }
  ): Promise<{ canary: CanaryRolloutState }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/canary/start`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  updateCanaryWeight(
    projectId: string,
    body: { weightPercent: number; actor: string; note?: string }
  ): Promise<{ canary: CanaryRolloutState }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/canary/weight`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  promoteCanary(
    projectId: string,
    body: { actor: string; note?: string }
  ): Promise<{ canary: CanaryRolloutState }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/canary/promote`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  rollbackCanary(
    projectId: string,
    body: { actor: string; note?: string }
  ): Promise<{ canary: CanaryRolloutState }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/canary/rollback`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  exportDeploymentConfig(
    projectId: string
  ): Promise<{ deploymentConfig: Record<string, unknown> }> {
    return jsonFetch(`/api/projects/${encodeURIComponent(projectId)}/canary/export`);
  },

  buildVoiceWsUrl(params: {
    projectId: string;
    gitRef?: string;
    useCanary?: boolean;
    seatId?: string;
    routingMode?: RoutingMode;
    forceOffline?: boolean;
  }): string {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const qs = new URLSearchParams({ projectId: params.projectId });
    if (params.gitRef) qs.set("gitRef", params.gitRef);
    if (params.useCanary) qs.set("useCanary", "true");
    if (params.seatId) qs.set("seatId", params.seatId);
    if (params.routingMode) qs.set("routingMode", params.routingMode);
    if (params.forceOffline !== undefined) qs.set("forceOffline", String(params.forceOffline));
    return `${proto}//${window.location.host}/ws/voice-session?${qs.toString()}`;
  }
};

export function toRelativeEvalArtifactPath(runId: string, absOrRelPath?: string): string | null {
  if (!absOrRelPath) return null;
  const normalized = absOrRelPath.replace(/\\/g, "/");
  const marker = `/${runId}/`;
  const idx = normalized.indexOf(marker);
  if (idx >= 0) {
    return normalized.slice(idx + marker.length);
  }
  // Already relative like "case_xxx_r0/recording_stereo.wav"
  if (!normalized.includes(":") && !normalized.startsWith("/")) {
    return normalized;
  }
  // Fallback: last 2 segments
  const parts = normalized.split("/");
  return parts.slice(-2).join("/");
}
