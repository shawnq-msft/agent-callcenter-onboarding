import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PRRecordSchema,
  type Blueprint,
  type ImprovementProposal,
  type PRComparisonReport,
  type PRRecord
} from "@cc-onboarding/shared";
import { readBlueprintTree, writeBlueprintTree } from "./blueprint-store.js";
import { runGit } from "./git-exec.js";

export interface RemotePRAdapter {
  readonly kind: "github" | "ado";
  syncPR(pr: PRRecord, repoDir: string): Promise<{ remoteUrl: string }>;
}

export class BlueprintPRManager {
  private readonly rootDataDir: string;
  private readonly remoteAdapter?: RemotePRAdapter;

  constructor(options: { rootDataDir: string; remoteAdapter?: RemotePRAdapter }) {
    this.rootDataDir = options.rootDataDir;
    this.remoteAdapter = options.remoteAdapter;
  }

  getRepoDir(projectId: string): string {
    return path.join(this.rootDataDir, "blueprints", projectId);
  }

  private getMetaDir(projectId: string): string {
    return path.join(this.rootDataDir, "prs", projectId);
  }

  private getWorktreesDir(projectId: string): string {
    return path.join(this.rootDataDir, "worktrees", projectId);
  }

  async initProjectRepo(projectId: string, initialBlueprint: Blueprint): Promise<{
    repoDir: string;
    commitSha: string;
    versionTag: string;
  }> {
    const repoDir = this.getRepoDir(projectId);
    await mkdir(repoDir, { recursive: true });
    await mkdir(this.getMetaDir(projectId), { recursive: true });

    const isRepo = await runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], {
      allowFailure: true
    });
    if (isRepo.exitCode !== 0) {
      await runGit(repoDir, ["init", "-b", "main"]);
      await runGit(repoDir, ["config", "user.name", "CallCenter Onboarding Bot"]);
      await runGit(repoDir, ["config", "user.email", "cc-onboarding@local.dev"]);
      // Avoid CRLF diff noise on Windows
      await runGit(repoDir, ["config", "core.autocrlf", "false"]);
    }

    await writeBlueprintTree(repoDir, initialBlueprint);
    await runGit(repoDir, ["add", "-A"]);

    const status = await runGit(repoDir, ["status", "--porcelain"]);
    if (status.stdout.length > 0) {
      await runGit(repoDir, [
        "commit",
        "-m",
        `chore(blueprint): initialize ${initialBlueprint.name} (${initialBlueprint.version})`
      ]);
    }

    const head = await runGit(repoDir, ["rev-parse", "HEAD"]);
    const versionTag = initialBlueprint.version.startsWith("v")
      ? initialBlueprint.version
      : `v${initialBlueprint.version}`;
    await runGit(repoDir, ["tag", "-f", versionTag, head.stdout]);

    return {
      repoDir,
      commitSha: head.stdout,
      versionTag
    };
  }

  async readMainBlueprint(projectId: string): Promise<Blueprint> {
    const repoDir = this.getRepoDir(projectId);
    return readBlueprintTree(repoDir);
  }

  async readBlueprintAtRef(projectId: string, gitRef: string): Promise<Blueprint> {
    const repoDir = this.getRepoDir(projectId);
    const out = await runGit(repoDir, ["show", `${gitRef}:blueprint.json`]);
    return JSON.parse(out.stdout) as Blueprint;
  }

  async createPR(options: {
    projectId: string;
    title: string;
    description: string;
    branchName?: string;
    baseBranch?: string;
    iteration?: number;
    proposal?: ImprovementProposal;
    spoilerCheckPassed?: boolean;
    candidateBlueprint: Blueprint;
  }): Promise<PRRecord> {
    const repoDir = this.getRepoDir(options.projectId);
    const prNumber = await this.nextPrNumber(options.projectId);
    const prId = `PR-${String(prNumber).padStart(3, "0")}`;
    const targetBranch = options.baseBranch ?? "main";
    const sourceBranch =
      options.branchName ??
      `improve/${prId.toLowerCase()}-${Date.now().toString(36)}`;

    const baseCommitSha = (await runGit(repoDir, ["rev-parse", targetBranch])).stdout;

    // Create isolated git worktree on the new branch so `main` working tree is NEVER dirtied
    const worktreePath = path.join(
      this.getWorktreesDir(options.projectId),
      sourceBranch.replace(/\//g, "_")
    );
    await mkdir(path.dirname(worktreePath), { recursive: true });
    await rm(worktreePath, { recursive: true, force: true });

    await runGit(repoDir, ["worktree", "add", "-b", sourceBranch, worktreePath, targetBranch]);
    try {
      await writeBlueprintTree(worktreePath, options.candidateBlueprint);
      await runGit(worktreePath, ["add", "-A"]);
      const status = await runGit(worktreePath, ["status", "--porcelain"]);
      if (status.stdout.length === 0) {
        await runGit(worktreePath, [
          "commit",
          "--allow-empty",
          "-m",
          `feat(improve): ${options.title}`
        ]);
      } else {
        await runGit(worktreePath, ["commit", "-m", `feat(improve): ${options.title}`]);
      }
      const headCommitSha = (await runGit(worktreePath, ["rev-parse", "HEAD"])).stdout;
      const diffRes = await runGit(repoDir, ["diff", `${baseCommitSha}..${headCommitSha}`]);
      const statRes = await runGit(repoDir, ["diff", "--stat", `${baseCommitSha}..${headCommitSha}`]);
      const filesRes = await runGit(repoDir, [
        "diff",
        "--name-only",
        `${baseCommitSha}..${headCommitSha}`
      ]);

      const now = new Date().toISOString();
      let record: PRRecord = PRRecordSchema.parse({
        prId,
        number: prNumber,
        projectId: options.projectId,
        title: options.title,
        description: options.description,
        sourceBranch,
        targetBranch,
        baseCommitSha,
        headCommitSha,
        status: "open",
        iteration: options.iteration ?? 0,
        proposal: options.proposal,
        diffStat: statRes.stdout,
        diffText: diffRes.stdout,
        changedFiles: filesRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        spoilerCheckPassed: options.spoilerCheckPassed ?? true,
        createdAt: now,
        updatedAt: now
      });

      if (this.remoteAdapter) {
        try {
          const synced = await this.remoteAdapter.syncPR(record, repoDir);
          record = { ...record, remotePrUrl: synced.remoteUrl };
        } catch {
          // Remote PR sync is optional and must not block local Git PR creation
        }
      }

      await this.savePRRecord(record);
      return record;
    } finally {
      await this.cleanupWorktree(repoDir, worktreePath);
    }
  }

  /**
   * Executes a callback inside an isolated temporary git worktree checked out at `gitRef`.
   */
  async withWorktree<T>(
    projectId: string,
    gitRef: string,
    fn: (worktreeDir: string, blueprint: Blueprint) => Promise<T>
  ): Promise<T> {
    const repoDir = this.getRepoDir(projectId);
    const dirName = `eval_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const worktreePath = path.join(this.getWorktreesDir(projectId), dirName);
    await mkdir(path.dirname(worktreePath), { recursive: true });

    await runGit(repoDir, ["worktree", "add", "--detach", worktreePath, gitRef]);
    try {
      const bp = await readBlueprintTree(worktreePath);
      return await fn(worktreePath, bp);
    } finally {
      await this.cleanupWorktree(repoDir, worktreePath);
    }
  }

  private async cleanupWorktree(repoDir: string, worktreePath: string): Promise<void> {
    await runGit(repoDir, ["worktree", "remove", "--force", worktreePath], {
      allowFailure: true
    });
    await runGit(repoDir, ["worktree", "prune"], {
      allowFailure: true
    });
    try {
      await rm(worktreePath, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 150
      });
    } catch {
      // Best-effort cleanup: Windows AV or brief git handle lag can keep an empty
      // temp worktree dir busy momentarily; never mask the PR/eval result.
    }
  }

  async attachComparisonReport(
    projectId: string,
    prId: string,
    comparison: PRComparisonReport
  ): Promise<PRRecord> {
    const pr = await this.getPR(projectId, prId);
    const updated: PRRecord = {
      ...pr,
      comparison,
      updatedAt: new Date().toISOString()
    };
    await this.savePRRecord(updated);
    return updated;
  }

  /**
   * Merges an open PR into `main` and creates an immutable release tag.
   * Requires explicit human `approvedBy` confirmation and rejects PRs with unresolved
   * hard blockers unless `forceOverrideHardBlockers` is explicitly passed.
   */
  async mergePR(options: {
    projectId: string;
    prId: string;
    approvedBy: string;
    note?: string;
    forceOverrideHardBlockers?: boolean;
  }): Promise<{ pr: PRRecord; mergedCommit: string; releaseTag: string }> {
    if (!options.approvedBy || options.approvedBy.trim().length === 0) {
      throw new Error("Human confirmation required: approvedBy cannot be empty when merging a PR.");
    }

    const pr = await this.getPR(options.projectId, options.prId);
    if (pr.status !== "open") {
      throw new Error(`PR ${pr.prId} is already in status '${pr.status}' and cannot be merged.`);
    }
    if (
      (pr.comparison?.hardGuardrailRegressed || !pr.spoilerCheckPassed) &&
      !options.forceOverrideHardBlockers
    ) {
      throw new Error(
        `PR ${pr.prId} blocked by hard guardrail / spoiler regression check.`
      );
    }

    const repoDir = this.getRepoDir(options.projectId);
    await runGit(repoDir, ["checkout", pr.targetBranch]);
    await runGit(repoDir, [
      "merge",
      "--no-ff",
      pr.sourceBranch,
      "-m",
      `Merge ${pr.prId}: ${pr.title} (approved by ${options.approvedBy})`
    ]);

    const mergedCommit = (await runGit(repoDir, ["rev-parse", "HEAD"])).stdout;
    const releaseTag = `v-pr-${pr.prId.toLowerCase()}-${mergedCommit.slice(0, 7)}`;
    await runGit(repoDir, ["tag", "-f", releaseTag, mergedCommit]);

    const now = new Date().toISOString();
    const updated: PRRecord = {
      ...pr,
      status: "merged",
      approvedBy: options.approvedBy,
      approvedAt: now,
      mergedTag: releaseTag,
      updatedAt: now
    };
    await this.savePRRecord(updated);

    return { pr: updated, mergedCommit, releaseTag };
  }

  async rejectPR(options: {
    projectId: string;
    prId: string;
    rejectedBy: string;
    reason?: string;
  }): Promise<PRRecord> {
    const pr = await this.getPR(options.projectId, options.prId);
    if (pr.status !== "open") {
      throw new Error(`PR ${pr.prId} is already '${pr.status}'.`);
    }
    const updated: PRRecord = {
      ...pr,
      status: "rejected",
      description: options.reason
        ? `${pr.description}\n\n[Rejected by ${options.rejectedBy}: ${options.reason}]`
        : `${pr.description}\n\n[Rejected by ${options.rejectedBy}]`,
      updatedAt: new Date().toISOString()
    };
    await this.savePRRecord(updated);
    return updated;
  }

  async listPRs(projectId: string): Promise<PRRecord[]> {
    const index = await this.readIndex(projectId);
    return index.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getPR(projectId: string, prId: string): Promise<PRRecord> {
    const index = await this.readIndex(projectId);
    const found = index.find((p) => p.prId === prId);
    if (!found) {
      throw new Error(`PR ${prId} not found for project ${projectId}.`);
    }
    return found;
  }

  async listTags(projectId: string): Promise<Array<{ tag: string; commit: string }>> {
    const repoDir = this.getRepoDir(projectId);
    const res = await runGit(repoDir, [
      "for-each-ref",
      "--sort=-creatordate",
      "--format=%(refname:short) %(objectname)",
      "refs/tags"
    ]);
    if (!res.stdout) return [];
    return res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length >= 2)
      .map(([tag, commit]) => ({ tag: tag!, commit: commit! }));
  }

  private async nextPrNumber(projectId: string): Promise<number> {
    const existing = await this.readIndex(projectId);
    return existing.length + 1;
  }

  private async readIndex(projectId: string): Promise<PRRecord[]> {
    const file = path.join(this.getMetaDir(projectId), "prs.json");
    try {
      const raw = await readFile(file, "utf8");
      const parsed = JSON.parse(raw) as unknown[];
      return parsed.map((item) => PRRecordSchema.parse(item));
    } catch {
      return [];
    }
  }

  private async savePRRecord(record: PRRecord): Promise<void> {
    const dir = this.getMetaDir(record.projectId);
    await mkdir(dir, { recursive: true });
    const list = await this.readIndex(record.projectId);
    const idx = list.findIndex((p) => p.prId === record.prId);
    if (idx >= 0) {
      list[idx] = record;
    } else {
      list.push(record);
    }
    await writeFile(path.join(dir, "prs.json"), `${JSON.stringify(list, null, 2)}\n`, "utf8");
  }
}
