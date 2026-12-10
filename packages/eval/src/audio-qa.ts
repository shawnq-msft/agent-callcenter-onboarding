import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AudibleAudioSegment } from "@cc-onboarding/runtime";
import type { AudioOverlapQa, AudioPostProcessMeta } from "@cc-onboarding/shared";

export interface TimelineAudioSegment {
  startMs: number;
  endMs: number;
  pcm16: Uint8Array;
}

const SAMPLE_RATE_24K = 24000;

function writeWavHeader(dataBytes: number, sampleRate: number, channels: number): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

/**
 * Generates deterministic synthetic 24kHz PCM16 speech-like customer audio
 * for text-only eval turns so stereo timeline rendering & overlap QA always operate
 * on real acoustic waveforms.
 */
export function synthesizeCustomerSpeechPcm24k(durationMs: number, freqHz = 195): Uint8Array {
  const samples = Math.max(240, Math.round((SAMPLE_RATE_24K * durationMs) / 1000));
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const t = i / SAMPLE_RATE_24K;
    const env = Math.sin(Math.PI * ((t % 0.18) / 0.18)) * 0.32;
    const val = Math.round(
      32767 * env * (0.7 * Math.sin(2 * Math.PI * freqHz * t) + 0.3 * Math.sin(2 * Math.PI * (freqHz * 2.1) * t))
    );
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, val)), i * 2);
  }
  return new Uint8Array(buf);
}

/**
 * Renders a 24kHz 16-bit PCM stereo WAV (`recording_stereo.wav`) on a unified wall-clock timeline:
 * - Left channel = Agent post-flush audible output
 * - Right channel = Customer / Human input
 */
export async function renderStereoWav24k(options: {
  agentSegments: AudibleAudioSegment[];
  customerSegments: TimelineAudioSegment[];
  outputPath: string;
}): Promise<{ durationMs: number; totalSamples: number }> {
  const maxEndMs = Math.max(
    1000,
    ...options.agentSegments.map((s) => s.endMs),
    ...options.customerSegments.map((s) => s.endMs)
  );
  const totalSamples = Math.ceil((maxEndMs / 1000) * SAMPLE_RATE_24K);
  const left = new Int32Array(totalSamples);
  const right = new Int32Array(totalSamples);

  const mixChannel = (target: Int32Array, segs: TimelineAudioSegment[]) => {
    for (const seg of segs) {
      const startSample = Math.max(0, Math.round((seg.startMs / 1000) * SAMPLE_RATE_24K));
      const view = new Int16Array(
        seg.pcm16.buffer,
        seg.pcm16.byteOffset,
        Math.floor(seg.pcm16.byteLength / 2)
      );
      for (let i = 0; i < view.length && startSample + i < totalSamples; i++) {
        target[startSample + i] += view[i]!;
      }
    }
  };

  mixChannel(left, options.agentSegments);
  mixChannel(right, options.customerSegments);

  const pcmBuf = Buffer.alloc(totalSamples * 4); // 2 channels * 2 bytes
  for (let i = 0; i < totalSamples; i++) {
    const l = Math.max(-32768, Math.min(32767, left[i]!));
    const r = Math.max(-32768, Math.min(32767, right[i]!));
    pcmBuf.writeInt16LE(l, i * 4);
    pcmBuf.writeInt16LE(r, i * 4 + 2);
  }

  await mkdir(path.dirname(options.outputPath), { recursive: true });
  const wav = Buffer.concat([writeWavHeader(pcmBuf.byteLength, SAMPLE_RATE_24K, 2), pcmBuf]);
  await writeFile(options.outputPath, wav);

  return { durationMs: Math.round((totalSamples / SAMPLE_RATE_24K) * 1000), totalSamples };
}

/**
 * Automated stereo overlap QA per Voice Agent Benchmark Stage 5:
 * Scans 250ms windows for simultaneous Left (Agent) and Right (Customer) RMS > 300.
 * Flags any unexpected overlap >= 1000ms outside planned barge-in windows.
 */
export async function analyzeStereoOverlapQa(options: {
  stereoWavPath: string;
  expectedBargeInWindows?: Array<{ startMs: number; endMs: number }>;
  rmsThreshold?: number;
  maxAllowedUnexpectedOverlapMs?: number;
}): Promise<AudioOverlapQa> {
  const rmsThreshold = options.rmsThreshold ?? 300;
  const maxAllowedMs = options.maxAllowedUnexpectedOverlapMs ?? 1000;
  const expectedBargeIns = options.expectedBargeInWindows ?? [];

  const buf = await readFile(options.stereoWavPath);
  if (buf.byteLength <= 44) {
    return {
      checked: true,
      overlapWindows: [],
      unexpectedOverlapCount: 0,
      maxUnexpectedOverlapMs: 0,
      passed: true
    };
  }

  const sampleRate = buf.readUInt32LE(24) || SAMPLE_RATE_24K;
  const channels = buf.readUInt16LE(22) || 2;
  const dataStart = 44;
  const frameBytes = channels * 2;
  const totalFrames = Math.floor((buf.byteLength - dataStart) / frameBytes);
  const windowMs = 250;
  const windowFrames = Math.max(1, Math.round((sampleRate * windowMs) / 1000));

  const rawOverlaps: Array<{ startMs: number; endMs: number }> = [];
  for (let frame = 0; frame < totalFrames; frame += windowFrames) {
    const endFrame = Math.min(totalFrames, frame + windowFrames);
    let sumSqL = 0;
    let sumSqR = 0;
    const count = endFrame - frame;
    for (let i = frame; i < endFrame; i++) {
      const off = dataStart + i * frameBytes;
      const l = buf.readInt16LE(off);
      const r = channels >= 2 ? buf.readInt16LE(off + 2) : 0;
      sumSqL += l * l;
      sumSqR += r * r;
    }
    const rmsL = Math.sqrt(sumSqL / Math.max(1, count));
    const rmsR = Math.sqrt(sumSqR / Math.max(1, count));
    if (rmsL > rmsThreshold && rmsR > rmsThreshold) {
      const startMs = Math.round((frame / sampleRate) * 1000);
      const endMs = Math.round((endFrame / sampleRate) * 1000);
      const prev = rawOverlaps[rawOverlaps.length - 1];
      if (prev && startMs <= prev.endMs + 250) {
        prev.endMs = endMs;
      } else {
        rawOverlaps.push({ startMs, endMs });
      }
    }
  }

  const overlapWindows = rawOverlaps.map((w) => {
    const durationMs = w.endMs - w.startMs;
    const expectedBargeIn = expectedBargeIns.some(
      (b) => w.startMs <= b.endMs + 500 && w.endMs >= b.startMs - 500
    );
    return { startMs: w.startMs, endMs: w.endMs, durationMs, expectedBargeIn };
  });

  const unexpected = overlapWindows.filter(
    (w) => !w.expectedBargeIn && w.durationMs >= maxAllowedMs
  );
  const maxUnexpectedOverlapMs =
    unexpected.length > 0 ? Math.max(...unexpected.map((w) => w.durationMs)) : 0;

  return {
    checked: true,
    overlapWindows,
    unexpectedOverlapCount: unexpected.length,
    maxUnexpectedOverlapMs,
    passed: unexpected.length === 0
  };
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Call-center realism audio post-processing (`recording_16k_mono_post.wav`):
 * - Peak-safe stereo-to-mono remix (preserves single-speaker loudness)
 * - Resample 24kHz -> 16kHz mono PCM16
 * - Active-speech RMS over 20ms frames (>= 300 threshold)
 * - Deterministic seeded Gaussian white noise at target SNR (default 18 dB)
 * - Subtle realistic office/agent ambient mouse clicks
 */
export async function postProcessCallCenterAudio(options: {
  stereoWavPath: string;
  outputPath: string;
  targetSnrDb?: number;
  targetSampleRateHz?: number;
  seed?: number;
}): Promise<AudioPostProcessMeta> {
  const targetSnrDb = options.targetSnrDb ?? 18;
  const targetRate = options.targetSampleRateHz ?? 16000;
  const rng = mulberry32(options.seed ?? 20260401);

  const buf = await readFile(options.stereoWavPath);
  const srcRate = buf.readUInt32LE(24) || SAMPLE_RATE_24K;
  const channels = buf.readUInt16LE(22) || 2;
  const dataStart = 44;
  const frameBytes = channels * 2;
  const srcFrames = Math.max(1, Math.floor((buf.byteLength - dataStart) / frameBytes));

  // 1. Peak-safe stereo-to-mono remix
  const monoSrc = new Float64Array(srcFrames);
  let maxPeak = 0;
  for (let i = 0; i < srcFrames; i++) {
    const off = dataStart + i * frameBytes;
    const l = buf.readInt16LE(off);
    const r = channels >= 2 ? buf.readInt16LE(off + 2) : 0;
    const sum = l + r;
    monoSrc[i] = sum;
    if (Math.abs(sum) > maxPeak) maxPeak = Math.abs(sum);
  }
  const peakLimit = 32767 * 0.9;
  const remixScale = maxPeak > peakLimit ? peakLimit / maxPeak : 1.0;
  for (let i = 0; i < srcFrames; i++) {
    monoSrc[i] = monoSrc[i]! * remixScale;
  }

  // 2. Linear anti-aliased downsample (24kHz -> 16kHz)
  const dstFrames = Math.max(1, Math.round((srcFrames * targetRate) / srcRate));
  const monoDst = new Float64Array(dstFrames);
  const ratio = srcRate / targetRate;
  for (let i = 0; i < dstFrames; i++) {
    const srcPos = i * ratio;
    const i0 = Math.min(srcFrames - 1, Math.floor(srcPos));
    const i1 = Math.min(srcFrames - 1, i0 + 1);
    const frac = srcPos - i0;
    monoDst[i] = monoSrc[i0]! * (1 - frac) + monoSrc[i1]! * frac;
  }

  // 3. Active-speech RMS over 20ms frames (>= 300 threshold)
  const frameLen20ms = Math.max(1, Math.round((targetRate * 20) / 1000));
  let activeSumSq = 0;
  let activeSamples = 0;
  for (let start = 0; start < dstFrames; start += frameLen20ms) {
    const end = Math.min(dstFrames, start + frameLen20ms);
    let fSq = 0;
    for (let i = start; i < end; i++) fSq += monoDst[i]! * monoDst[i]!;
    const rms = Math.sqrt(fSq / Math.max(1, end - start));
    if (rms >= 300) {
      activeSumSq += fSq;
      activeSamples += end - start;
    }
  }
  const speechRms = activeSamples > 0 ? Math.sqrt(activeSumSq / activeSamples) : 1500;
  const targetNoiseRms = speechRms / Math.pow(10, targetSnrDb / 20);

  // 4. Deterministic Box-Muller Gaussian white noise + subtle ambient office mouse clicks
  let noiseSumSq = 0;
  const outBuf = Buffer.alloc(dstFrames * 2);
  const clickSpacingSamples = Math.round(targetRate * 4.2);
  let mouseClicksAdded = 0;
  const clickIndices = new Set<number>();
  for (let pos = Math.round(targetRate * 1.1); pos < dstFrames - 64; pos += clickSpacingSamples) {
    clickIndices.add(pos);
    mouseClicksAdded++;
  }

  for (let i = 0; i < dstFrames; i++) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    const gauss = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const noise = gauss * targetNoiseRms;
    noiseSumSq += noise * noise;

    let click = 0;
    // Brief 2ms damped impulse for subtle mouse click realism
    for (const cPos of clickIndices) {
      const dt = i - cPos;
      if (dt >= 0 && dt < 32) {
        click = Math.exp(-dt / 6) * Math.sin(dt * 1.4) * targetNoiseRms * 2.2;
      }
    }

    const mixed = Math.max(-32768, Math.min(32767, Math.round(monoDst[i]! + noise + click)));
    outBuf.writeInt16LE(mixed, i * 2);
  }

  const actualNoiseRms = Math.sqrt(noiseSumSq / Math.max(1, dstFrames));
  const measuredWhiteNoiseSnrDb = Number(
    (20 * Math.log10(Math.max(1, speechRms) / Math.max(1e-6, actualNoiseRms))).toFixed(2)
  );

  await mkdir(path.dirname(options.outputPath), { recursive: true });
  const wav = Buffer.concat([writeWavHeader(outBuf.byteLength, targetRate, 1), outBuf]);
  await writeFile(options.outputPath, wav);

  return {
    outputPath: options.outputPath,
    sampleRateHz: targetRate,
    targetWhiteNoiseSnrDb: targetSnrDb,
    measuredWhiteNoiseSnrDb,
    mouseClicksAdded
  };
}
