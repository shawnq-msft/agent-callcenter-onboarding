import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CanaryRolloutStateSchema,
  type Blueprint,
  type CanaryRolloutState,
  type CanaryVersion
} from "@cc-onboarding/shared";

export interface CanaryVariantSelection {
  variant: "stable" | "canary";
  version: CanaryVersion;
  bucketPercent: number;
}

export interface CanaryTelemetrySample {
  variant: "stable" | "canary";
  turns?: number;
  seatSwitches?: number;
  toolCalls?: number;
  toolErrors?: number;
  escalations?: number;
  decisionLatencyMs?: number;
  usd?: number;
}

/**
 * Human-confirmed weighted canary rollout manager.
 *
 * ZERO AUTO-DEPLOY INVARIANT:
 * - Neither the self-improvement engine nor PR creation can ever mutate live weights.
 * - Every transition (`startCanary`, `updateWeight`, `promoteCanary`, `rollback`)
 *   requires an explicit human `actor` identifier and is recorded in the audit history.
 */
export class CanaryRolloutManager {
  private readonly statePath: string;
  private state: CanaryRolloutState | null = null;

  constructor(options: { projectDir: string }) {
    this.statePath = path.join(options.projectDir, "canary-state.json");
  }

  async init(options: {
    projectId: string;
    initialTag: string;
    initialCommitSha: string;
    actor?: string;
    notes?: string;
  }): Promise<CanaryRolloutState> {
    const existing = await this.loadIfExists();
    if (existing) {
      this.state = existing;
      return existing;
    }

    const now = new Date().toISOString();
    const initialVersion: CanaryVersion = {
      tag: options.initialTag,
      commitSha: options.initialCommitSha,
      createdAt: now,
      notes: options.notes ?? "Initial baseline release"
    };

    const state = CanaryRolloutStateSchema.parse({
      projectId: options.projectId,
      stableVersion: initialVersion,
      canaryWeightPercent: 0,
      status: "stable_only",
      updatedAt: now,
      history: [
        {
          timestamp: now,
          action: "init",
          actor: options.actor ?? "system",
          fromWeight: 0,
          toWeight: 0,
          stableTag: initialVersion.tag,
          note: initialVersion.notes
        }
      ],
      metrics: { stable: {}, canary: {} },
      versions: [initialVersion]
    });

    await this.save(state);
    return state;
  }

  async loadIfExists(): Promise<CanaryRolloutState | null> {
    try {
      const raw = await readFile(this.statePath, "utf8");
      const parsed = CanaryRolloutStateSchema.parse(JSON.parse(raw));
      this.state = parsed;
      return parsed;
    } catch {
      return null;
    }
  }

  async getState(): Promise<CanaryRolloutState> {
    if (this.state) return this.state;
    const loaded = await this.loadIfExists();
    if (!loaded) {
      throw new Error(`Canary state not initialized at ${this.statePath}`);
    }
    return loaded;
  }

  private async save(state: CanaryRolloutState): Promise<void> {
    await mkdir(path.dirname(this.statePath), { recursive: true });
    await writeFile(this.statePath, JSON.stringify(state, null, 2), "utf8");
    this.state = state;
  }

  async registerReleaseVersion(version: CanaryVersion): Promise<CanaryRolloutState> {
    const state = await this.getState();
    const exists = state.versions.some((v) => v.tag === version.tag);
    if (!exists) {
      state.versions.push(version);
      state.updatedAt = new Date().toISOString();
      await this.save(state);
    }
    return state;
  }

  async startCanary(options: {
    canaryTag: string;
    weightPercent: number;
    actor: string;
    note?: string;
  }): Promise<CanaryRolloutState> {
    if (!options.actor.trim()) {
      throw new Error("Human actor confirmation is required to start canary rollout.");
    }
    const weight = Math.max(1, Math.min(100, Math.round(options.weightPercent)));
    const state = await this.getState();
    const version = state.versions.find((v) => v.tag === options.canaryTag);
    if (!version) {
      throw new Error(`Release version '${options.canaryTag}' is not registered.`);
    }

    const prevWeight = state.canaryWeightPercent;
    const now = new Date().toISOString();
    state.canaryVersion = version;
    state.canaryWeightPercent = weight;
    state.status = "canary_active";
    state.updatedAt = now;
    state.metrics.canary = {
      sessions: 0,
      turns: 0,
      seatSwitches: 0,
      toolCalls: 0,
      toolErrors: 0,
      escalations: 0,
      totalDecisionLatencyMs: 0,
      totalUsd: 0
    };
    state.history.push({
      timestamp: now,
      action: "start_canary",
      actor: options.actor,
      fromWeight: prevWeight,
      toWeight: weight,
      stableTag: state.stableVersion.tag,
      canaryTag: version.tag,
      note: options.note
    });

    await this.save(state);
    return state;
  }

  async updateWeight(options: {
    weightPercent: number;
    actor: string;
    note?: string;
  }): Promise<CanaryRolloutState> {
    if (!options.actor.trim()) {
      throw new Error("Human actor confirmation is required to update canary weight.");
    }
    const state = await this.getState();
    if (!state.canaryVersion) {
      throw new Error("No active canary version to adjust weight for.");
    }
    const weight = Math.max(0, Math.min(100, Math.round(options.weightPercent)));
    const prevWeight = state.canaryWeightPercent;
    const now = new Date().toISOString();
    state.canaryWeightPercent = weight;
    state.status = weight > 0 ? "canary_active" : "stable_only";
    state.updatedAt = now;
    state.history.push({
      timestamp: now,
      action: "update_weight",
      actor: options.actor,
      fromWeight: prevWeight,
      toWeight: weight,
      stableTag: state.stableVersion.tag,
      canaryTag: state.canaryVersion.tag,
      note: options.note
    });

    await this.save(state);
    return state;
  }

  async promoteCanary(options: { actor: string; note?: string }): Promise<CanaryRolloutState> {
    if (!options.actor.trim()) {
      throw new Error("Human actor confirmation is required to promote canary to 100%.");
    }
    const state = await this.getState();
    if (!state.canaryVersion) {
      throw new Error("No active canary version to promote.");
    }

    const prevWeight = state.canaryWeightPercent;
    const promoted = state.canaryVersion;
    const now = new Date().toISOString();

    state.stableVersion = promoted;
    state.canaryVersion = undefined;
    state.canaryWeightPercent = 0;
    state.status = "stable_only";
    state.updatedAt = now;
    state.history.push({
      timestamp: now,
      action: "promote",
      actor: options.actor,
      fromWeight: prevWeight,
      toWeight: 100,
      stableTag: promoted.tag,
      canaryTag: promoted.tag,
      note: options.note ?? "Promoted canary to 100% stable"
    });

    await this.save(state);
    return state;
  }

  async rollback(options: { actor: string; note?: string }): Promise<CanaryRolloutState> {
    if (!options.actor.trim()) {
      throw new Error("Human actor confirmation is required to rollback canary.");
    }
    const state = await this.getState();
    const prevWeight = state.canaryWeightPercent;
    const prevCanaryTag = state.canaryVersion?.tag;
    const now = new Date().toISOString();

    state.canaryVersion = undefined;
    state.canaryWeightPercent = 0;
    state.status = "rolled_back";
    state.updatedAt = now;
    state.history.push({
      timestamp: now,
      action: "rollback",
      actor: options.actor,
      fromWeight: prevWeight,
      toWeight: 0,
      stableTag: state.stableVersion.tag,
      canaryTag: prevCanaryTag,
      note: options.note ?? "Rolled back canary traffic to 100% stable"
    });

    await this.save(state);
    return state;
  }

  /**
   * Deterministic sticky routing by sessionId hash into [0..99].
   */
  async selectVariant(sessionId: string): Promise<CanaryVariantSelection> {
    const state = await this.getState();
    const hash = createHash("sha256").update(sessionId).digest();
    const bucketPercent = hash.readUInt32BE(0) % 100;

    if (
      state.status === "canary_active" &&
      state.canaryVersion &&
      state.canaryWeightPercent > 0 &&
      bucketPercent < state.canaryWeightPercent
    ) {
      return {
        variant: "canary",
        version: state.canaryVersion,
        bucketPercent
      };
    }

    return {
      variant: "stable",
      version: state.stableVersion,
      bucketPercent
    };
  }

  async recordTelemetry(sample: CanaryTelemetrySample): Promise<CanaryRolloutState> {
    const state = await this.getState();
    const bucket = sample.variant === "canary" ? state.metrics.canary : state.metrics.stable;
    bucket.sessions += 1;
    bucket.turns += sample.turns ?? 0;
    bucket.seatSwitches += sample.seatSwitches ?? 0;
    bucket.toolCalls += sample.toolCalls ?? 0;
    bucket.toolErrors += sample.toolErrors ?? 0;
    bucket.escalations += sample.escalations ?? 0;
    bucket.totalDecisionLatencyMs += sample.decisionLatencyMs ?? 0;
    bucket.totalUsd = Number((bucket.totalUsd + (sample.usd ?? 0)).toFixed(6));
    state.updatedAt = new Date().toISOString();
    await this.save(state);
    return state;
  }

  exportDeploymentConfig(blueprint: Blueprint, state: CanaryRolloutState): Record<string, unknown> {
    return {
      exportedAt: new Date().toISOString(),
      projectId: blueprint.id,
      rollout: {
        status: state.status,
        stableTag: state.stableVersion.tag,
        stableCommitSha: state.stableVersion.commitSha,
        canaryTag: state.canaryVersion?.tag ?? null,
        canaryCommitSha: state.canaryVersion?.commitSha ?? null,
        canaryWeightPercent: state.canaryWeightPercent
      },
      azureVoiceLive: {
        apiVersion: blueprint.voiceConfig.apiVersion,
        model: blueprint.voiceConfig.model,
        voice: {
          type: blueprint.voiceConfig.voiceType,
          name: blueprint.voiceConfig.voiceName
        },
        routingMode: blueprint.voiceConfig.routingMode,
        turnDetection: {
          type: blueprint.voiceConfig.vadType,
          create_response: blueprint.voiceConfig.routingMode === "async_next_turn",
          threshold: blueprint.voiceConfig.threshold,
          silence_duration_ms: blueprint.voiceConfig.silenceDurationMs,
          prefix_padding_ms: blueprint.voiceConfig.prefixPaddingMs
        }
      },
      decisionRouter: {
        deployment: blueprint.routerConfig.deployment,
        endpointPath: "/providers/microsoft/v1/systemone",
        switchThreshold: blueprint.routerConfig.switchThreshold,
        switchMargin: blueprint.routerConfig.switchMargin,
        switchGateThreshold: blueprint.routerConfig.switchGateThreshold,
        escalationThreshold: blueprint.routerConfig.escalationThreshold,
        defaultSeatId: blueprint.defaultSeatId
      },
      seats: blueprint.seats.map((s) => ({
        id: s.id,
        name: s.name,
        decisionCriteria: s.decisionCriteria,
        toolNames: s.toolNames,
        allowedTransitions: s.allowedTransitions
      }))
    };
  }
}
