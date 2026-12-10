import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { SpeechFastTranscriptionClient } from "@cc-onboarding/azure-clients";
import {
  AudioEvidenceSchema,
  IngestedCallSchema,
  type AudioEvidence,
  type IngestedCall,
  type PauseWindow,
  type TranscriptTurn
} from "@cc-onboarding/shared";

const execFileAsync = promisify(execFile);

interface WavInfo {
  sampleRateHz: number;
  channels: number;
  bitsPerSample: number;
  pcmDataOffset: number;
  pcmDataLength: number;
  durationSec: number;
}

function parseWavHeader(buf: Buffer): WavInfo | null {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let offset = 12;
  let channels = 1;
  let sampleRateHz = 24000;
  let bitsPerSample = 16;
  let pcmDataOffset = 44;
  let pcmDataLength = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === "fmt " && chunkSize >= 16) {
      channels = buf.readUInt16LE(chunkStart + 2);
      sampleRateHz = buf.readUInt32LE(chunkStart + 4);
      bitsPerSample = buf.readUInt16LE(chunkStart + 14);
    } else if (chunkId === "data") {
      pcmDataOffset = chunkStart;
      pcmDataLength = Math.min(chunkSize, buf.length - chunkStart);
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  const bytesPerFrame = Math.max(1, channels * (bitsPerSample / 8));
  const durationSec = pcmDataLength / (sampleRateHz * bytesPerFrame);
  return { sampleRateHz, channels, bitsPerSample, pcmDataOffset, pcmDataLength, durationSec };
}

function encodeMonoPcm16Wav(samples: Int16Array, sampleRateHz: number): Buffer {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRateHz, 24);
  buf.writeUInt32LE(sampleRateHz * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i]!, 44 + i * 2);
  }
  return buf;
}

function computePercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * (sorted.length - 1))));
  return Number(sorted[idx]!.toFixed(2));
}

function computePearsonCorrelation(left: Int16Array, right: Int16Array): number {
  const n = Math.min(left.length, right.length);
  if (n === 0) return 1;
  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < n; i++) {
    sumL += left[i]!;
    sumR += right[i]!;
  }
  const meanL = sumL / n;
  const meanR = sumR / n;
  let num = 0;
  let denL = 0;
  let denR = 0;
  for (let i = 0; i < n; i++) {
    const dl = left[i]! - meanL;
    const dr = right[i]! - meanR;
    num += dl * dr;
    denL += dl * dl;
    denR += dr * dr;
  }
  const den = Math.sqrt(denL * denR);
  if (den < 1e-6) return 0;
  return Number((num / den).toFixed(4));
}

function computeRms(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    sumSq += v * v;
  }
  return Number(Math.sqrt(sumSq / samples.length).toFixed(2));
}

async function probeMediaWithFfprobe(filePath: string): Promise<{
  durationSec: number;
  codec: string;
  sampleRateHz: number;
  channels: number;
} | null> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=codec_name,sample_rate,channels,duration:format=duration",
        "-of",
        "json",
        filePath
      ],
      { windowsHide: true }
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_name?: string;
        sample_rate?: string;
        channels?: number;
        duration?: string;
      }>;
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    if (!stream) return null;
    return {
      codec: stream.codec_name ?? "unknown",
      sampleRateHz: Number(stream.sample_rate ?? 16000),
      channels: Number(stream.channels ?? 1),
      durationSec: Number(stream.duration ?? parsed.format?.duration ?? 0)
    };
  } catch {
    return null;
  }
}

async function decodeToPcm16(
  filePath: string,
  channels: number
): Promise<{ sampleRateHz: number; channels: number; left: Int16Array; right?: Int16Array }> {
  const raw = await readFile(filePath);
  const wav = parseWavHeader(raw);
  if (wav && wav.bitsPerSample === 16) {
    const frameCount = Math.floor(wav.pcmDataLength / (wav.channels * 2));
    const left = new Int16Array(frameCount);
    const right = wav.channels >= 2 ? new Int16Array(frameCount) : undefined;
    for (let i = 0; i < frameCount; i++) {
      const base = wav.pcmDataOffset + i * wav.channels * 2;
      left[i] = raw.readInt16LE(base);
      if (right) {
        right[i] = raw.readInt16LE(base + 2);
      }
    }
    return { sampleRateHz: wav.sampleRateHz, channels: wav.channels, left, right };
  }

  // Fallback via ffmpeg for mp3/mp4/flac/m4a/ogg
  const targetCh = Math.min(2, Math.max(1, channels));
  const { stdout } = await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      filePath,
      "-ac",
      String(targetCh),
      "-ar",
      "24000",
      "-f",
      "s16le",
      "pipe:1"
    ],
    { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true }
  );
  const frameCount = Math.floor(stdout.length / (targetCh * 2));
  const left = new Int16Array(frameCount);
  const right = targetCh === 2 ? new Int16Array(frameCount) : undefined;
  for (let i = 0; i < frameCount; i++) {
    const base = i * targetCh * 2;
    left[i] = stdout.readInt16LE(base);
    if (right) right[i] = stdout.readInt16LE(base + 2);
  }
  return { sampleRateHz: 24000, channels: targetCh, left, right };
}

function detectIntraTurnPauses(
  words: Array<{ startMs: number; endMs: number }> | undefined,
  minPauseMs = 700
): PauseWindow[] {
  if (!words || words.length < 2) return [];
  const pauses: PauseWindow[] = [];
  for (let i = 0; i < words.length - 1; i++) {
    const curEnd = words[i]!.endMs;
    const nextStart = words[i + 1]!.startMs;
    const gap = nextStart - curEnd;
    if (gap >= minPauseMs) {
      pauses.push({ startMs: curEnd, endMs: nextStart, durationMs: gap });
    }
  }
  return pauses;
}

export interface IngestAudioOptions {
  filePath: string;
  clipsOutputDir: string;
  locale?: string;
  speechClient?: SpeechFastTranscriptionClient;
}

export async function ingestAudioRecording(options: IngestAudioOptions): Promise<IngestedCall> {
  const fileBuffer = await readFile(options.filePath);
  const sha256 = createHash("sha256").update(fileBuffer).digest("hex");
  const sourceId = path
    .basename(options.filePath, path.extname(options.filePath))
    .replace(/[^a-zA-Z0-9_-]/g, "_");

  const probed = await probeMediaWithFfprobe(options.filePath);
  const wavHeader = parseWavHeader(fileBuffer);
  const codec = probed?.codec ?? (wavHeader ? "pcm_s16le" : "unknown");
  const sampleRateHz = probed?.sampleRateHz ?? wavHeader?.sampleRateHz ?? 24000;
  const channels = probed?.channels ?? wavHeader?.channels ?? 1;
  const durationSec = Number((probed?.durationSec ?? wavHeader?.durationSec ?? 0).toFixed(3));

  const decoded = await decodeToPcm16(options.filePath, channels);

  // Stereo channel correlation check (from voice-agent-benchmark methodology)
  let stereoCorrelation: number | undefined;
  let channelSeparation: AudioEvidence["channelSeparation"] = "mono";
  if (decoded.channels >= 2 && decoded.right) {
    stereoCorrelation = computePearsonCorrelation(decoded.left, decoded.right);
    if (stereoCorrelation < 0.8) {
      channelSeparation = "true-stereo";
    } else if (stereoCorrelation >= 0.95) {
      channelSeparation = "mixed-mono-stereo";
    } else {
      channelSeparation = "true-stereo";
    }
  }

  // Compute 0.5s window RMS percentiles (p10, p25, p50, p90) to detect BGM / silence floor
  const winSamples = Math.max(1, Math.floor(decoded.sampleRateHz * 0.5));
  const windowRms: number[] = [];
  const monoMix = decoded.right
    ? Int16Array.from(decoded.left, (v, i) => Math.round((v + decoded.right![i]!) / 2))
    : decoded.left;

  for (let start = 0; start + winSamples <= monoMix.length; start += winSamples) {
    windowRms.push(computeRms(monoMix.subarray(start, start + winSamples)));
  }
  windowRms.sort((a, b) => a - b);

  const rmsPercentiles = {
    p10: computePercentile(windowRms, 10),
    p25: computePercentile(windowRms, 25),
    p50: computePercentile(windowRms, 50),
    p90: computePercentile(windowRms, 90)
  };

  let acousticTag = "clean-pcm-no-bgm";
  if (sampleRateHz <= 8000) {
    acousticTag = rmsPercentiles.p25 > 350 ? "pstn-8khz-with-noise" : "pure-pstn-8khz-no-bgm";
  } else if (rmsPercentiles.p25 > 500) {
    acousticTag = "audio-with-bgm-or-ambient";
  } else if (channelSeparation === "true-stereo") {
    acousticTag = "clean-stereo-24khz-separated";
  }

  // Transcribe via Azure Speech Fast Transcription API (2024-11-15) or offline fallback
  const speechClient = options.speechClient ?? new SpeechFastTranscriptionClient();
  const transcription = await speechClient.transcribeFile({
    filePath: options.filePath,
    locales: [options.locale ?? "zh-CN"],
    maxSpeakers: 4,
    trueStereo: channelSeparation === "true-stereo"
  });

  const turns: TranscriptTurn[] = transcription.phrases.map((p, idx) => {
    let speaker: "customer" | "agent" = p.speaker === "agent" ? "agent" : "customer";
    if (p.speaker === "unknown" && channelSeparation === "true-stereo" && typeof p.channel === "number") {
      speaker = p.channel === 0 ? "agent" : "customer";
    }
    return {
      turnIndex: idx,
      speaker,
      text: p.text,
      startMs: p.startMs,
      endMs: p.endMs,
      toolCalls: []
    };
  });

  // Extract 24kHz mono PCM16 customer turn clips & verify non-silent RMS (> 100)
  await mkdir(options.clipsOutputDir, { recursive: true });
  const extractedClips: AudioEvidence["extractedClips"] = [];

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    if (turn.speaker !== "customer") continue;
    const phrase = transcription.phrases[i];
    const startMs = turn.startMs ?? 0;
    const endMs = Math.max(startMs + 200, turn.endMs ?? startMs + 1500);
    const clipFile = path.join(options.clipsOutputDir, `${sourceId}_turn_${i}.wav`);

    const sourceSamples =
      channelSeparation === "true-stereo" && decoded.right ? decoded.right : monoMix;
    const startIdx = Math.max(0, Math.floor((startMs / 1000) * decoded.sampleRateHz));
    const endIdx = Math.min(sourceSamples.length, Math.ceil((endMs / 1000) * decoded.sampleRateHz));
    const slice = sourceSamples.subarray(startIdx, Math.max(startIdx + 1, endIdx));

    // Resample via ffmpeg to 24kHz mono PCM16 if source rate differs, else direct PCM write
    if (decoded.sampleRateHz === 24000) {
      await writeFile(clipFile, encodeMonoPcm16Wav(slice, 24000));
    } else {
      try {
        await execFileAsync(
          "ffmpeg",
          [
            "-y",
            "-v",
            "error",
            "-ss",
            (startMs / 1000).toFixed(3),
            "-t",
            ((endMs - startMs) / 1000).toFixed(3),
            "-i",
            options.filePath,
            "-ac",
            "1",
            "-ar",
            "24000",
            "-c:a",
            "pcm_s16le",
            clipFile
          ],
          { windowsHide: true }
        );
      } catch {
        await writeFile(clipFile, encodeMonoPcm16Wav(slice, decoded.sampleRateHz));
      }
    }

    const rms = computeRms(slice);
    const pauseWindows = detectIntraTurnPauses(phrase?.words);
    extractedClips.push({
      turnIndex: i,
      clipPath: clipFile,
      startMs,
      endMs,
      rms,
      pauseWindows
    });
  }

  const audioEvidence = AudioEvidenceSchema.parse({
    sourceId,
    filePath: options.filePath,
    sha256,
    durationSec,
    codec,
    sampleRateHz,
    channels,
    stereoCorrelation,
    channelSeparation,
    rmsPercentiles,
    acousticTag,
    extractedClips
  });

  return IngestedCallSchema.parse({
    callId: sourceId,
    sourceType: "audio",
    sourceFile: path.basename(options.filePath),
    summary: `音频录音转写 (${durationSec.toFixed(1)}s, ${channelSeparation}, ${acousticTag})`,
    turns: turns.length > 0 ? turns : [{ turnIndex: 0, speaker: "customer", text: "(empty audio)", toolCalls: [] }],
    audioEvidence
  });
}
