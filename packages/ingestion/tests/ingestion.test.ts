import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ingestDirectoryDataset,
  parseScriptContent,
  parseToolsContent
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("@cc-onboarding/ingestion", () => {
  it("ingests the full demo-callcenter dataset (JSONL, TXT, OpenAPI+mocks, stereo WAV)", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "cc-ingest-test-"));
    tempDirs.push(tmp);

    const demoDir = path.resolve(process.cwd(), "fixtures", "demo-callcenter");
    const dataset = await ingestDirectoryDataset({
      datasetDir: demoDir,
      clipsOutputDir: path.join(tmp, "clips"),
      includeAudio: true
    });

    // 5 calls from calls.jsonl + 1 from call_handoff_bargein.txt + 1 from sample_call_01.wav
    expect(dataset.calls.length).toBe(7);
    expect(dataset.tools.length).toBe(7);

    // Verify OpenAPI mocks merged properly
    const catalogTool = dataset.tools.find((t) => t.name === "query_vehicle_catalog");
    expect(catalogTool).toBeDefined();
    expect(catalogTool!.mockRules.length).toBeGreaterThan(0);

    // Verify stereo WAV audio evidence
    const audioCall = dataset.calls.find((c) => c.sourceType === "audio");
    expect(audioCall).toBeDefined();
    expect(audioCall!.audioEvidence).toBeDefined();
    expect(audioCall!.audioEvidence!.channelSeparation).toBe("true-stereo");
    expect(audioCall!.audioEvidence!.stereoCorrelation!).toBeLessThan(0.8);
    expect(audioCall!.audioEvidence!.extractedClips.length).toBeGreaterThan(0);
    expect(audioCall!.audioEvidence!.extractedClips[0]!.rms).toBeGreaterThan(100);
  });

  it("parses CSV transcripts and MCP tool schemas", () => {
    const csv = [
      "call_id,speaker,text,seat",
      "c1,客户,我想查一下订单状态,order_billing_refund",
      "c1,坐席,好的请问您的订单号是多少,order_billing_refund"
    ].join("\n");
    const calls = parseScriptContent(csv, "sample.csv");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.turns).toHaveLength(2);
    expect(calls[0]!.turns[0]!.speaker).toBe("customer");

    const mcp = JSON.stringify({
      tools: [
        {
          name: "lookup_order",
          description: "Look up an order",
          inputSchema: {
            type: "object",
            properties: { order_id: { type: "string" } },
            required: ["order_id"]
          }
        }
      ]
    });
    const tools = parseToolsContent(mcp, "mcp-tools.json");
    expect(tools).toHaveLength(1);
    expect(tools[0]!.name).toBe("lookup_order");
  });
});
