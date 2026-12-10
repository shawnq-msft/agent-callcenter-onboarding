import type { IncomingMessage, Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import {
  createVoiceLiveTransport,
  Decision1Client,
  loadAzureClientsConfig
} from "@cc-onboarding/azure-clients";
import { VoiceLiveSeatOrchestrator, type RuntimeEvent } from "@cc-onboarding/runtime";
import {
  calculateCostUsd,
  calculateUsdPerMin,
  type RoutingMode
} from "@cc-onboarding/shared";
import type { ProjectWorkspaceStore } from "./workspace-store.js";

type ClientControlMessage =
  | { type: "user_text"; text: string; bargeInBeforeSend?: boolean }
  | { type: "audio_chunk"; pcm16Base64: string }
  | { type: "barge_in" }
  | { type: "force_seat"; seatId: string }
  | { type: "set_routing_mode"; routingMode: RoutingMode }
  | { type: "get_snapshot" }
  | { type: "ping" };

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function attachVoiceSessionWebSocket(
  httpServer: HttpServer,
  store: ProjectWorkspaceStore
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (url.pathname !== "/ws/voice-session") {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, url);
    });
  });

  wss.on("connection", (ws: WebSocket, _req: IncomingMessage, url: URL) => {
    void handleConnection(ws, url, store);
  });

  return wss;
}

async function handleConnection(
  ws: WebSocket,
  url: URL,
  store: ProjectWorkspaceStore
): Promise<void> {
  const projectId = url.searchParams.get("projectId") ?? "demo-auto-callcenter";
  const gitRef = url.searchParams.get("gitRef") || undefined;
  const useCanary = url.searchParams.get("useCanary") === "true";
  const requestedSeatId = url.searchParams.get("seatId") || undefined;
  const requestedMode = url.searchParams.get("routingMode") as RoutingMode | null;
  const forceOfflineParam = url.searchParams.get("forceOffline");
  const sessionId =
    url.searchParams.get("sessionId") ||
    `live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  let orchestrator: VoiceLiveSeatOrchestrator | null = null;
  let variant: "stable" | "canary" | "preview_ref" = "stable";
  let versionTag = "main";
  let bucketPercent: number | undefined;
  const startedAtMs = Date.now();
  let telemetryRecorded = false;

  const recordCanaryTelemetry = async () => {
    if (telemetryRecorded || !orchestrator || !useCanary) return;
    if (variant !== "stable" && variant !== "canary") return;
    telemetryRecorded = true;
    try {
      const snap = orchestrator.getSnapshot();
      const seatSwitches = snap.routingTraces.filter((r) => r.switched).length;
      const toolErrors = snap.toolTraces.filter((t) => !t.allowed || Boolean(t.error)).length;
      const escalations = snap.routingTraces.filter(
        (r) => r.selectedSeatId === "human_escalation" && r.switched
      ).length;
      const decisionLatencyMs = snap.routingTraces.reduce((acc, r) => acc + r.latencyMs, 0);
      await store.getCanaryManager(projectId).recordTelemetry({
        variant,
        turns: snap.routingTraces.length,
        seatSwitches,
        toolCalls: snap.toolTraces.length,
        toolErrors,
        escalations,
        decisionLatencyMs,
        usd: snap.totalUsd
      });
    } catch {
      // Do not crash socket teardown on telemetry error
    }
  };

  try {
    const resolved = await store.resolveBlueprintForSession({
      projectId,
      gitRef,
      useCanary,
      sessionId
    });
    variant = resolved.variant;
    versionTag = resolved.versionTag;
    bucketPercent = resolved.bucketPercent;

    const azureCfg = loadAzureClientsConfig();
    const forceOffline =
      forceOfflineParam === "true"
        ? true
        : forceOfflineParam === "false"
          ? false
          : azureCfg.providerMode === "offline" || !azureCfg.voiceliveEndpoint;

    const effectiveCfg = {
      ...azureCfg,
      providerMode: forceOffline ? ("offline" as const) : azureCfg.providerMode
    };
    const transport = createVoiceLiveTransport({
      config: effectiveCfg,
      model: resolved.blueprint.voiceConfig.model
    });
    const decisionClient = new Decision1Client(effectiveCfg);

    orchestrator = new VoiceLiveSeatOrchestrator({
      sessionId,
      blueprint: resolved.blueprint,
      initialSeatId: requestedSeatId,
      routingMode: requestedMode ?? resolved.blueprint.voiceConfig.routingMode,
      transport,
      decisionClient
    });

    const emitTelemetrySnapshot = () => {
      if (!orchestrator) return;
      const snap = orchestrator.getSnapshot();
      const durationMs = Math.max(1000, Date.now() - startedAtMs);
      const cost = calculateCostUsd(snap.usage, resolved.blueprint.voiceConfig.model);
      const usdPerMin = calculateUsdPerMin(cost.totalUsd, durationMs);
      sendJson(ws, {
        type: "telemetry",
        sessionId: snap.sessionId,
        activeSeatId: snap.activeSeatId,
        routingMode: snap.routingMode,
        provider: snap.provider,
        variant,
        versionTag,
        bucketPercent,
        durationMs,
        usage: snap.usage,
        cost,
        usdPerMin
      });
    };

    orchestrator.onEvent((evt: RuntimeEvent) => {
      if (evt.type === "agent_audio_delta") {
        sendJson(ws, {
          type: "agent_audio_delta",
          timestampMs: evt.timestampMs,
          responseId: evt.responseId,
          sampleRateHz: 24000,
          pcm16Base64: Buffer.from(evt.pcm16).toString("base64")
        });
        return;
      }
      sendJson(ws, evt);
      if (evt.type === "response_done") {
        emitTelemetrySnapshot();
      }
    });

    await orchestrator.connect();

    sendJson(ws, {
      type: "session_meta",
      sessionId,
      projectId,
      variant,
      versionTag,
      bucketPercent,
      provider: transport.provider,
      model: resolved.blueprint.voiceConfig.model,
      voiceName: resolved.blueprint.voiceConfig.voiceName,
      decisionDeployment: resolved.blueprint.routerConfig.deployment,
      routingMode: requestedMode ?? resolved.blueprint.voiceConfig.routingMode,
      activeSeatId: orchestrator.getActiveSeat().id,
      seats: resolved.blueprint.seats.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        toolNames: s.toolNames
      }))
    });
    emitTelemetrySnapshot();
  } catch (err) {
    sendJson(ws, {
      type: "error",
      timestampMs: 0,
      message: err instanceof Error ? err.message : String(err)
    });
    ws.close(1011, "Failed to initialize voice session");
    return;
  }

  ws.on("message", async (rawData, isBinary) => {
    if (!orchestrator) return;
    try {
      if (isBinary) {
        const buf = Buffer.isBuffer(rawData)
          ? rawData
          : Buffer.from(rawData as ArrayBuffer);
        await orchestrator.sendAudioChunk(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
        return;
      }

      const msg = JSON.parse(rawData.toString("utf8")) as ClientControlMessage;
      switch (msg.type) {
        case "user_text": {
          const text = msg.text?.trim();
          if (!text) return;
          const result = await orchestrator.handleUserTextTurn(text, {
            bargeInBeforeSend: msg.bargeInBeforeSend
          });
          sendJson(ws, { type: "turn_completed", result });
          break;
        }
        case "audio_chunk": {
          if (!msg.pcm16Base64) return;
          const buf = Buffer.from(msg.pcm16Base64, "base64");
          await orchestrator.sendAudioChunk(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
          break;
        }
        case "barge_in": {
          const flush = orchestrator.simulateBargeIn();
          sendJson(ws, { type: "barge_in_ack", flush });
          break;
        }
        case "force_seat": {
          const seat = await orchestrator.forceSwitchSeat(msg.seatId, "webui_manual_override");
          sendJson(ws, { type: "seat_override_ack", seatId: seat.id, seatName: seat.name });
          break;
        }
        case "set_routing_mode": {
          orchestrator.setRoutingMode(msg.routingMode);
          sendJson(ws, { type: "routing_mode_ack", routingMode: msg.routingMode });
          break;
        }
        case "get_snapshot": {
          sendJson(ws, { type: "snapshot", snapshot: orchestrator.getSnapshot() });
          break;
        }
        case "ping": {
          sendJson(ws, { type: "pong", timestampMs: Date.now() });
          break;
        }
      }
    } catch (err) {
      sendJson(ws, {
        type: "error",
        timestampMs: Date.now() - startedAtMs,
        message: err instanceof Error ? err.message : String(err)
      });
    }
  });

  ws.on("close", () => {
    void (async () => {
      await recordCanaryTelemetry();
      await orchestrator?.disconnect();
    })();
  });
}
