import { readdir } from "node:fs/promises";
import path from "node:path";
import type { IngestedCall, ToolSpec } from "@cc-onboarding/shared";
import { ingestAudioRecording } from "./audio-pipeline.js";
import { parseScriptFile } from "./script-parser.js";
import { parseToolsFile } from "./tool-parser.js";

export * from "./script-parser.js";
export * from "./tool-parser.js";
export * from "./audio-pipeline.js";

export interface IngestedDataset {
  calls: IngestedCall[];
  tools: ToolSpec[];
}

export async function ingestDirectoryDataset(options: {
  datasetDir: string;
  clipsOutputDir: string;
  includeAudio?: boolean;
}): Promise<IngestedDataset> {
  const calls: IngestedCall[] = [];
  let tools: ToolSpec[] = [];

  const scriptsDir = path.join(options.datasetDir, "scripts");
  try {
    const scriptFiles = await readdir(scriptsDir);
    for (const file of scriptFiles.sort()) {
      if (!/\.(jsonl|json|csv|txt|md)$/i.test(file)) continue;
      const parsed = await parseScriptFile(path.join(scriptsDir, file));
      calls.push(...parsed);
    }
  } catch {
    // optional directory
  }

  const toolsDir = path.join(options.datasetDir, "tools");
  try {
    const toolFiles = await readdir(toolsDir);
    const mocksPath = toolFiles.includes("mocks.json")
      ? path.join(toolsDir, "mocks.json")
      : undefined;
    for (const file of toolFiles.sort()) {
      if (file === "mocks.json") continue;
      if (!/\.(ya?ml|json)$/i.test(file)) continue;
      const parsed = await parseToolsFile(path.join(toolsDir, file), mocksPath);
      tools = tools.concat(parsed);
    }
  } catch {
    // optional directory
  }

  if (options.includeAudio !== false) {
    const audioDir = path.join(options.datasetDir, "audio");
    let audioFiles: string[] = [];
    try {
      audioFiles = await readdir(audioDir);
    } catch {
      audioFiles = [];
    }
    for (const file of audioFiles.sort()) {
      if (!/\.(wav|mp3|flac|m4a|ogg|mp4)$/i.test(file)) continue;
      const audioCall = await ingestAudioRecording({
        filePath: path.join(audioDir, file),
        clipsOutputDir: options.clipsOutputDir
      });
      calls.push(audioCall);
    }
  }

  return { calls, tools };
}
