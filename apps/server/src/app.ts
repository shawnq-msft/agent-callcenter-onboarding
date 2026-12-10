import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { loadAzureClientsConfig, shouldUseLiveAzure } from "@cc-onboarding/azure-clients";
import type { EvalMode } from "@cc-onboarding/eval";
import {
  BlueprintSchema,
  DEFAULTS,
  runBlueprintSpoilerCheck
} from "@cc-onboarding/shared";
import { attachVoiceSessionWebSocket } from "./voice-ws.js";
import {
  exportToolsSample,
  ProjectWorkspaceStore,
  type UploadedInputFile
} from "./workspace-store.js";

export interface CreateServerAppOptions {
  dataDir?: string;
  demoFixturesDir?: string;
  staticWebDistDir?: string;
}

const MIME_BY_EXT: Record<string, string> = {
  ".wav": "audio/wav",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch(next);
  };
}

function getParam(req: Request, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] ?? "" : val ?? "";
}

async function streamFileWithRange(req: Request, res: Response, filePath: string): Promise<void> {
  const fileStat = await stat(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const total = fileStat.size;

  const range = req.headers.range;
  if (range && ext === ".wav") {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    if (match) {
      const start = Number.parseInt(match[1]!, 10);
      const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
      if (start < total && start <= end) {
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Content-Length", String(end - start + 1));
        res.setHeader("Content-Type", contentType);
        createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Length", String(total));
  res.setHeader("Content-Type", contentType);
  createReadStream(filePath).pipe(res);
}

export function createServerApp(options?: CreateServerAppOptions) {
  const repoRoot = path.resolve(process.cwd());
  const dataDir = options?.dataDir ?? path.join(repoRoot, "data");
  const demoFixturesDir =
    options?.demoFixturesDir ?? path.join(repoRoot, "fixtures", "demo-callcenter");

  const store = new ProjectWorkspaceStore({ dataDir, demoFixturesDir });
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: "25mb" }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 30 * 1024 * 1024, files: 30 }
  });

  // --- Health & Runtime Capabilities ---
  app.get(
    "/api/health",
    asyncHandler(async (_req, res) => {
      const cfg = loadAzureClientsConfig();
      res.json({
        status: "ok",
        defaults: {
          voiceliveModel: cfg.voiceliveModel,
          ttsVoice: cfg.ttsVoice,
          decisionDeployment: cfg.decisionDeployment,
          llmDeployment: cfg.llmDeployment,
          routingMode: DEFAULTS.ROUTING_MODE
        },
        providers: {
          mode: cfg.providerMode,
          voiceLiveLiveReady: shouldUseLiveAzure(cfg.providerMode, cfg.voiceliveEndpoint),
          decision1LiveReady: shouldUseLiveAzure(cfg.providerMode, cfg.decisionEndpoint),
          llmLiveReady: shouldUseLiveAzure(cfg.providerMode, cfg.llmEndpoint),
          speechLiveReady: shouldUseLiveAzure(
            cfg.providerMode,
            cfg.speechEndpoint ?? cfg.speechRegion
          )
        }
      });
    })
  );

  app.get(
    "/api/demo/tools-template",
    asyncHandler(async (_req, res) => {
      const tools = await exportToolsSample(demoFixturesDir);
      res.json({ tools });
    })
  );

  // --- Projects & Onboarding ---
  app.get(
    "/api/projects",
    asyncHandler(async (_req, res) => {
      const projects = await store.listProjects();
      res.json({ projects });
    })
  );

  app.post(
    "/api/projects/demo",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as {
        projectId?: string;
        projectName?: string;
        profileMode?: "realistic_v0" | "polished";
        forceReset?: boolean;
      };
      const result = await store.bootstrapDemoProject({
        projectId: body.projectId,
        projectName: body.projectName,
        profileMode: body.profileMode ?? "realistic_v0",
        forceReset: body.forceReset ?? false
      });
      res.status(201).json(result);
    })
  );

  app.post(
    "/api/projects/onboard",
    upload.array("files", 30),
    asyncHandler(async (req, res) => {
      const uploadedFiles: UploadedInputFile[] = ((req.files as Express.Multer.File[]) ?? []).map(
        (f) => ({
          originalName: f.originalname,
          buffer: f.buffer
        })
      );

      const projectName =
        typeof req.body?.projectName === "string" && req.body.projectName.trim().length > 0
          ? req.body.projectName.trim()
          : "自定义呼叫中心项目";
      const profileMode =
        req.body?.profileMode === "polished" ? "polished" : "realistic_v0";
      const useLiveLlm = req.body?.useLiveLlm === true || req.body?.useLiveLlm === "true";

      let inlineScripts: Array<{ filename: string; content: string }> | undefined;
      if (Array.isArray(req.body?.inlineScripts)) {
        inlineScripts = req.body.inlineScripts;
      } else if (typeof req.body?.inlineScripts === "string" && req.body.inlineScripts.trim()) {
        inlineScripts = JSON.parse(req.body.inlineScripts);
      }

      const toolsJson =
        typeof req.body?.toolsJson === "string"
          ? req.body.toolsJson
          : req.body?.tools
            ? JSON.stringify(req.body.tools, null, 2)
            : undefined;

      const result = await store.createProjectFromUpload({
        projectName,
        files: uploadedFiles,
        inlineScripts,
        toolsJson,
        profileMode,
        useLiveLlm
      });
      res.status(201).json(result);
    })
  );

  app.get(
    "/api/projects/:projectId",
    asyncHandler(async (req, res) => {
      const overview = await store.getProjectOverview(getParam(req, "projectId"));
      res.json(overview);
    })
  );

  // --- Blueprint & Spoiler Check ---
  app.put(
    "/api/projects/:projectId/blueprint",
    asyncHandler(async (req, res) => {
      const body = req.body as {
        blueprint: unknown;
        actor?: string;
        createPR?: boolean;
        prTitle?: string;
        prDescription?: string;
        allowSpoilerOverride?: boolean;
      };
      const result = await store.updateBlueprint(getParam(req, "projectId"), body.blueprint, {
        actor: body.actor,
        createPR: body.createPR,
        prTitle: body.prTitle,
        prDescription: body.prDescription,
        allowSpoilerOverride: body.allowSpoilerOverride
      });
      res.json(result);
    })
  );

  app.post(
    "/api/projects/:projectId/spoiler-check",
    asyncHandler(async (req, res) => {
      const parsed = BlueprintSchema.parse(req.body?.blueprint ?? req.body);
      const report = runBlueprintSpoilerCheck(parsed);
      res.json({ spoilerCheck: report });
    })
  );

  // --- In-Set Evaluation & Audio Artifacts ---
  app.post(
    "/api/projects/:projectId/eval/estimate",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as {
        gitRef?: string;
        mode?: EvalMode;
        repeats?: number;
        splitFilter?: "all" | "optimize" | "guard";
      };
      const estimate = await store.estimateEval(getParam(req, "projectId"), body);
      res.json({ estimate });
    })
  );

  app.post(
    "/api/projects/:projectId/eval/run",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as {
        gitRef?: string;
        mode?: EvalMode;
        repeats?: number;
        concurrency?: number;
        splitFilter?: "all" | "optimize" | "guard";
        forceOffline?: boolean;
        postProcessAudio?: boolean;
        postProcessSnrDb?: number;
      };
      const summary = await store.executeEval(getParam(req, "projectId"), body);
      res.status(201).json({ summary });
    })
  );

  app.get(
    "/api/projects/:projectId/eval/runs",
    asyncHandler(async (req, res) => {
      const runs = await store.listEvalRuns(getParam(req, "projectId"));
      res.json({ runs });
    })
  );

  app.get(
    "/api/projects/:projectId/eval/runs/:runId",
    asyncHandler(async (req, res) => {
      const summary = await store.getEvalRun(
        getParam(req, "projectId"),
        getParam(req, "runId")
      );
      res.json({ summary });
    })
  );

  app.get(
    "/api/projects/:projectId/eval/runs/:runId/file",
    asyncHandler(async (req, res) => {
      const relPath = typeof req.query.path === "string" ? req.query.path : "";
      if (!relPath) {
        res.status(400).json({ error: "Missing 'path' query parameter." });
        return;
      }
      const absPath = await store.resolveEvalArtifactPath(
        getParam(req, "projectId"),
        getParam(req, "runId"),
        relPath
      );
      await streamFileWithRange(req, res, absPath);
    })
  );

  // --- Recursive Self-Improvement & SSE Stream ---
  app.post(
    "/api/projects/:projectId/improve/start",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as {
        maxIterations?: number;
        targetPassRate?: number;
        maxBudgetUsd?: number;
        evalMode?: EvalMode;
        repeats?: number;
        forceOffline?: boolean;
        useLiveLlm?: boolean;
      };
      const handle = store.startImprovementJob(getParam(req, "projectId"), body);
      res.status(202).json({ job: handle.job });
    })
  );

  app.get(
    "/api/projects/:projectId/improve/jobs",
    asyncHandler(async (req, res) => {
      const jobs = store.listImprovementJobs(getParam(req, "projectId"));
      res.json({ jobs });
    })
  );

  app.get(
    "/api/projects/:projectId/improve/jobs/:jobId",
    asyncHandler(async (req, res) => {
      const handle = store.getImprovementJob(getParam(req, "jobId"));
      if (!handle) {
        res.status(404).json({ error: "Improvement job not found." });
        return;
      }
      res.json({ job: handle.job, events: handle.events });
    })
  );

  app.get("/api/projects/:projectId/improve/jobs/:jobId/stream", (req, res) => {
    const handle = store.getImprovementJob(getParam(req, "jobId"));
    if (!handle) {
      res.status(404).json({ error: "Improvement job not found." });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const writeSse = (eventName: string, data: unknown) => {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Replay past events so late subscribers see full history
    for (const evt of handle.events) {
      writeSse("improvement", evt);
    }

    if (handle.job.status !== "running") {
      writeSse("done", handle.job);
      res.end();
      return;
    }

    const onEvent = (evt: unknown) => writeSse("improvement", evt);
    const onDone = (job: unknown) => {
      writeSse("done", job);
      cleanup();
      res.end();
    };
    const cleanup = () => {
      handle.emitter.off("event", onEvent);
      handle.emitter.off("done", onDone);
    };

    handle.emitter.on("event", onEvent);
    handle.emitter.on("done", onDone);
    req.on("close", cleanup);
  });

  // --- Blueprint Git PR Review & Human Merge ---
  app.get(
    "/api/projects/:projectId/prs",
    asyncHandler(async (req, res) => {
      const prs = await store.prManager.listPRs(getParam(req, "projectId"));
      res.json({ prs });
    })
  );

  app.get(
    "/api/projects/:projectId/prs/:prId",
    asyncHandler(async (req, res) => {
      const detail = await store.getPRDetail(
        getParam(req, "projectId"),
        getParam(req, "prId")
      );
      res.json(detail);
    })
  );

  app.post(
    "/api/projects/:projectId/prs/:prId/merge",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as {
        approvedBy?: string;
        note?: string;
        forceOverrideHardBlockers?: boolean;
      };
      if (!body.approvedBy || !body.approvedBy.trim()) {
        res.status(400).json({ error: "合并 PR 必须提供人工审批人姓名 (approvedBy)。" });
        return;
      }
      const result = await store.mergePRWithHumanConfirmation(
        getParam(req, "projectId"),
        getParam(req, "prId"),
        {
          approvedBy: body.approvedBy.trim(),
          note: body.note,
          forceOverrideHardBlockers: body.forceOverrideHardBlockers
        }
      );
      res.json(result);
    })
  );

  app.post(
    "/api/projects/:projectId/prs/:prId/reject",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as { rejectedBy?: string; reason?: string };
      const pr = await store.prManager.rejectPR({
        projectId: getParam(req, "projectId"),
        prId: getParam(req, "prId"),
        rejectedBy: body.rejectedBy?.trim() || "operator",
        reason: body.reason
      });
      res.json({ pr });
    })
  );

  // --- Human-Confirmed Canary Rollout ---
  app.get(
    "/api/projects/:projectId/canary",
    asyncHandler(async (req, res) => {
      const projectId = getParam(req, "projectId");
      const canary = await store.getCanaryManager(projectId).getState();
      const tags = await store.prManager.listTags(projectId);
      res.json({ canary, tags });
    })
  );

  app.post(
    "/api/projects/:projectId/canary/start",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as {
        canaryTag?: string;
        weightPercent?: number;
        actor?: string;
        note?: string;
      };
      if (!body.canaryTag || !body.actor?.trim()) {
        res.status(400).json({ error: "启动灰度发布必须提供 canaryTag 与人工确认人 (actor)。" });
        return;
      }
      const canary = await store.getCanaryManager(getParam(req, "projectId")).startCanary({
        canaryTag: body.canaryTag,
        weightPercent: body.weightPercent ?? 10,
        actor: body.actor.trim(),
        note: body.note
      });
      res.json({ canary });
    })
  );

  app.post(
    "/api/projects/:projectId/canary/weight",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as {
        weightPercent?: number;
        actor?: string;
        note?: string;
      };
      if (typeof body.weightPercent !== "number" || !body.actor?.trim()) {
        res.status(400).json({ error: "调整灰度比例必须提供 weightPercent 与人工确认人 (actor)。" });
        return;
      }
      const canary = await store.getCanaryManager(getParam(req, "projectId")).updateWeight({
        weightPercent: body.weightPercent,
        actor: body.actor.trim(),
        note: body.note
      });
      res.json({ canary });
    })
  );

  app.post(
    "/api/projects/:projectId/canary/promote",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as { actor?: string; note?: string };
      if (!body.actor?.trim()) {
        res.status(400).json({ error: "全量发布必须提供人工确认人 (actor)。" });
        return;
      }
      const canary = await store.getCanaryManager(getParam(req, "projectId")).promoteCanary({
        actor: body.actor.trim(),
        note: body.note
      });
      res.json({ canary });
    })
  );

  app.post(
    "/api/projects/:projectId/canary/rollback",
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as { actor?: string; note?: string };
      if (!body.actor?.trim()) {
        res.status(400).json({ error: "一键回滚必须提供人工确认人 (actor)。" });
        return;
      }
      const canary = await store.getCanaryManager(getParam(req, "projectId")).rollback({
        actor: body.actor.trim(),
        note: body.note
      });
      res.json({ canary });
    })
  );

  app.get(
    "/api/projects/:projectId/canary/export",
    asyncHandler(async (req, res) => {
      const projectId = getParam(req, "projectId");
      const blueprint = await store.prManager.readMainBlueprint(projectId);
      const canaryMgr = store.getCanaryManager(projectId);
      const state = await canaryMgr.getState();
      const deploymentConfig = canaryMgr.exportDeploymentConfig(blueprint, state);
      res.json({ deploymentConfig });
    })
  );

  // Optional production static frontend serving
  if (options?.staticWebDistDir) {
    app.use(express.static(options.staticWebDistDir));
  }

  // Error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("ENOENT") || message.includes("not found") ? 404 : 400;
    res.status(status).json({ error: message });
  });

  const server = http.createServer(app);
  const wss = attachVoiceSessionWebSocket(server, store);

  const close = async () => {
    await new Promise<void>((resolve) => {
      wss.close(() => {
        server.close(() => resolve());
      });
    });
  };

  return { app, server, wss, store, close };
}
