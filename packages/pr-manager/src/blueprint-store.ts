import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { BlueprintSchema, type Blueprint } from "@cc-onboarding/shared";

/**
 * Serializes a Blueprint into a human-diffable Git directory layout so `git diff`
 * in PR review clearly highlights per-seat prompt changes, Decision-1 criteria
 * changes, tool bindings, and eval cases.
 */
export async function writeBlueprintTree(repoDir: string, blueprint: Blueprint): Promise<void> {
  const parsed = BlueprintSchema.parse(blueprint);
  const seatsDir = path.join(repoDir, "seats");
  const toolsDir = path.join(repoDir, "tools");
  const evalDir = path.join(repoDir, "eval");

  await mkdir(seatsDir, { recursive: true });
  await mkdir(toolsDir, { recursive: true });
  await mkdir(evalDir, { recursive: true });

  // Clean stale seat/tool files before writing current snapshot
  for (const dir of [seatsDir, toolsDir]) {
    const existing = await readdir(dir).catch(() => []);
    await Promise.all(existing.map((f) => rm(path.join(dir, f), { force: true })));
  }

  await writeFile(
    path.join(repoDir, "blueprint.json"),
    `${JSON.stringify(parsed, null, 2)}\n`,
    "utf8"
  );

  for (const seat of parsed.seats) {
    await writeFile(
      path.join(seatsDir, `${seat.id}.prompt.md`),
      `${seat.promptMarkdown.trimEnd()}\n`,
      "utf8"
    );
    const { promptMarkdown: _ignored, ...meta } = seat;
    await writeFile(
      path.join(seatsDir, `${seat.id}.meta.json`),
      `${JSON.stringify(meta, null, 2)}\n`,
      "utf8"
    );
  }

  for (const tool of parsed.tools) {
    await writeFile(
      path.join(toolsDir, `${tool.name}.json`),
      `${JSON.stringify(tool, null, 2)}\n`,
      "utf8"
    );
  }

  await writeFile(
    path.join(evalDir, "cases.json"),
    `${JSON.stringify(parsed.evalCases, null, 2)}\n`,
    "utf8"
  );
}

export async function readBlueprintTree(repoDir: string): Promise<Blueprint> {
  const raw = await readFile(path.join(repoDir, "blueprint.json"), "utf8");
  return BlueprintSchema.parse(JSON.parse(raw));
}
