import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import {
  IngestedCallSchema,
  type IngestedCall,
  type TranscriptTurn
} from "@cc-onboarding/shared";

function normalizeSpeaker(raw: string): "customer" | "agent" | "system" {
  const s = raw.trim().toLowerCase();
  if (
    s.includes("customer") ||
    s.includes("user") ||
    s.includes("caller") ||
    s.includes("客户") ||
    s.includes("用户") ||
    s.includes("来电")
  ) {
    return "customer";
  }
  if (s.includes("system") || s.includes("系统")) {
    return "system";
  }
  return "agent";
}

function parseTimestampToMs(raw?: string): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const mmss = /^(\d+):(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (mmss) {
    return Math.round((Number(mmss[1]) * 60 + Number(mmss[2])) * 1000);
  }
  const hhmmss = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (hhmmss) {
    return Math.round(
      (Number(hhmmss[1]) * 3600 + Number(hhmmss[2]) * 60 + Number(hhmmss[3])) * 1000
    );
  }
  const num = Number(trimmed);
  if (!Number.isNaN(num)) {
    return num > 10000 ? Math.round(num) : Math.round(num * 1000);
  }
  return undefined;
}

function parseCallObject(rawObj: Record<string, unknown>, fallbackId: string, sourceFile?: string): IngestedCall {
  const rawTurns = Array.isArray(rawObj.turns)
    ? rawObj.turns
    : Array.isArray(rawObj.messages)
      ? rawObj.messages
      : Array.isArray(rawObj.dialogue)
        ? rawObj.dialogue
        : [];

  const turns: TranscriptTurn[] = rawTurns.map((item, idx) => {
    const t = (item ?? {}) as Record<string, unknown>;
    const speaker = normalizeSpeaker(String(t.speaker ?? t.role ?? "customer"));
    const text = String(t.text ?? t.content ?? t.utterance ?? "").trim();
    const rawToolCalls = Array.isArray(t.toolCalls)
      ? t.toolCalls
      : Array.isArray(t.tool_calls)
        ? t.tool_calls
        : [];
    const toolCalls = rawToolCalls.map((tc) => {
      const obj = tc as Record<string, unknown>;
      return {
        name: String(obj.name ?? "unknown_tool"),
        arguments: (obj.arguments ?? obj.args ?? {}) as Record<string, unknown>,
        result: obj.result
      };
    });

    return {
      turnIndex: typeof t.turnIndex === "number" ? t.turnIndex : idx,
      speaker,
      text: text || "(empty)",
      startMs: typeof t.startMs === "number" ? t.startMs : undefined,
      endMs: typeof t.endMs === "number" ? t.endMs : undefined,
      seatHint: typeof t.seatHint === "string"
        ? t.seatHint
        : typeof t.seat === "string"
          ? t.seat
          : undefined,
      toolCalls
    };
  });

  const seatSeq = Array.isArray(rawObj.seatSequence)
    ? (rawObj.seatSequence as unknown[]).map(String)
    : Array.from(
        new Set(turns.map((t) => t.seatHint).filter((s): s is string => Boolean(s)))
      );

  return IngestedCallSchema.parse({
    callId: String(rawObj.callId ?? rawObj.id ?? fallbackId),
    sourceType: "script",
    sourceFile,
    summary: typeof rawObj.summary === "string" ? rawObj.summary : undefined,
    outcome: typeof rawObj.outcome === "string" ? rawObj.outcome : undefined,
    seatSequence: seatSeq,
    turns
  });
}

export function parseScriptContent(
  content: string,
  fileName: string
): IngestedCall[] {
  const ext = path.extname(fileName).toLowerCase();
  const baseId = path.basename(fileName, ext).replace(/[^a-zA-Z0-9_-]/g, "_") || "call";

  if (ext === ".jsonl") {
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.map((line, i) => {
      const obj = JSON.parse(line) as Record<string, unknown>;
      return parseCallObject(obj, `${baseId}_${i + 1}`, fileName);
    });
  }

  if (ext === ".json") {
    const parsed = JSON.parse(content) as unknown;
    if (Array.isArray(parsed)) {
      if (parsed.length > 0 && typeof parsed[0] === "object" && parsed[0] !== null && ("turns" in parsed[0] || "messages" in parsed[0])) {
        return (parsed as Record<string, unknown>[]).map((obj, i) =>
          parseCallObject(obj, `${baseId}_${i + 1}`, fileName)
        );
      }
      return [parseCallObject({ callId: baseId, turns: parsed }, baseId, fileName)];
    }
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.calls)) {
      return (obj.calls as Record<string, unknown>[]).map((c, i) =>
        parseCallObject(c, `${baseId}_${i + 1}`, fileName)
      );
    }
    return [parseCallObject(obj, baseId, fileName)];
  }

  if (ext === ".csv") {
    const rows = parseCsv(content, {
      columns: true,
      skip_empty_lines: true,
      trim: true
    }) as Array<Record<string, string>>;

    const byCall = new Map<string, TranscriptTurn[]>();
    for (const row of rows) {
      const cid = row.callId || row.call_id || row.session_id || baseId;
      const list = byCall.get(cid) ?? [];
      const speaker = normalizeSpeaker(row.speaker || row.role || "customer");
      const text = (row.text || row.utterance || row.content || "").trim();
      if (!text) continue;
      const startMs = parseTimestampToMs(row.startMs || row.start_ms || row.timestamp);
      const endMs = parseTimestampToMs(row.endMs || row.end_ms);
      list.push({
        turnIndex: list.length,
        speaker,
        text,
        startMs,
        endMs,
        seatHint: row.seatHint || row.seat || undefined,
        toolCalls: []
      });
      byCall.set(cid, list);
    }

    return Array.from(byCall.entries())
      .filter(([, turns]) => turns.length > 0)
      .map(([callId, turns]) =>
        IngestedCallSchema.parse({
          callId,
          sourceType: "script",
          sourceFile: fileName,
          seatSequence: Array.from(
            new Set(turns.map((t) => t.seatHint).filter((s): s is string => Boolean(s)))
          ),
          turns
        })
      );
  }

  // Plain TXT / Markdown dialogue parser
  const lines = content.split(/\r?\n/);
  const turns: TranscriptTurn[] = [];
  let summary: string | undefined;
  let currentSeatHint: string | undefined;
  let callId = baseId;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("#")) {
      const heading = line.replace(/^#+\s*/, "").trim();
      if (!summary) summary = heading;
      const idMatch = /(?:call[_\s-]?id|通话ID|编号)[:：\s]+([a-zA-Z0-9_-]+)/i.exec(heading);
      if (idMatch?.[1]) callId = idMatch[1];
      continue;
    }

    const seatTag = /\[(?:坐席|seat)\s*[:：]\s*([a-zA-Z0-9_-]+)\]/i.exec(line);
    if (seatTag?.[1]) {
      currentSeatHint = seatTag[1];
    }

    let cleaned = line
      .replace(/\[(?:坐席|seat)\s*[:：]\s*[a-zA-Z0-9_-]+\]/gi, "")
      .trim();

    let startMs: number | undefined;
    const tsMatch = /^\[(\d{1,2}:\d{2}(?:\.\d+)?)\]\s*/.exec(cleaned);
    if (tsMatch?.[1]) {
      startMs = parseTimestampToMs(tsMatch[1]);
      cleaned = cleaned.slice(tsMatch[0].length).trim();
    }

    const toolCalls: TranscriptTurn["toolCalls"] = [];
    const toolRegex = /\[tool\s*[:：]\s*([a-zA-Z0-9_-]+)\s*(\{.*?\})?\]/gi;
    cleaned = cleaned.replace(toolRegex, (_m, name: string, jsonArgs?: string) => {
      let args: Record<string, unknown> = {};
      if (jsonArgs) {
        try {
          args = JSON.parse(jsonArgs) as Record<string, unknown>;
        } catch {
          args = {};
        }
      }
      toolCalls.push({ name, arguments: args });
      return "";
    }).trim();

    const speakerMatch =
      /^(客户|用户|来电|客服|坐席|AI|Agent|Customer|User|System|系统)[^:：]{0,16}[:：]\s*(.+)$/i.exec(
        cleaned
      );
    if (speakerMatch) {
      const speaker = normalizeSpeaker(speakerMatch[1]!);
      const text = speakerMatch[2]!.trim();
      turns.push({
        turnIndex: turns.length,
        speaker,
        text,
        startMs,
        seatHint: currentSeatHint,
        toolCalls
      });
    } else if (turns.length > 0 && cleaned.length > 0) {
      // Continuation line of previous speaker
      const prev = turns[turns.length - 1]!;
      prev.text = `${prev.text} ${cleaned}`.trim();
      if (toolCalls.length > 0) {
        prev.toolCalls.push(...toolCalls);
      }
    }
  }

  if (turns.length === 0) {
    throw new Error(`No dialogue turns could be parsed from script file '${fileName}'.`);
  }

  return [
    IngestedCallSchema.parse({
      callId,
      sourceType: "script",
      sourceFile: fileName,
      summary,
      seatSequence: Array.from(
        new Set(turns.map((t) => t.seatHint).filter((s): s is string => Boolean(s)))
      ),
      turns
    })
  ];
}

export async function parseScriptFile(filePath: string): Promise<IngestedCall[]> {
  const raw = await readFile(filePath, "utf8");
  return parseScriptContent(raw, path.basename(filePath));
}
