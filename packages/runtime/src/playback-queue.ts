export interface AudibleAudioSegment {
  startMs: number;
  endMs: number;
  pcm16: Uint8Array;
  responseId?: string;
}

export interface BargeInFlushResult {
  flushedAtMs: number;
  droppedMs: number;
  hadActiveAudio: boolean;
}

const BYTES_PER_MS_24K_PCM16 = 48; // 24000 samples/s * 2 bytes/sample / 1000

/**
 * Tracks scheduled 24kHz PCM16 mono Agent playback on a unified wall-clock timeline.
 * Enforces unconditional local flush on every `input_audio_buffer.speech_started`
 * (mirroring official Voice Live `skipPendingAudio()`) and preserves exact post-flush
 * audible segments for stereo WAV recording & overlap QA auditing.
 */
export class SimulatedPlaybackQueue {
  private segments: AudibleAudioSegment[] = [];
  private cursorEndMs = 0;

  enqueue(pcm16Chunk: Uint8Array, nowMs: number, responseId?: string): AudibleAudioSegment {
    const durationMs = pcm16Chunk.byteLength / BYTES_PER_MS_24K_PCM16;
    const startMs = Math.max(nowMs, this.cursorEndMs);
    const endMs = startMs + durationMs;
    const copy = new Uint8Array(pcm16Chunk.byteLength);
    copy.set(pcm16Chunk);
    const seg: AudibleAudioSegment = {
      startMs,
      endMs,
      pcm16: copy,
      responseId
    };
    this.segments.push(seg);
    this.cursorEndMs = endMs;
    return seg;
  }

  /**
   * Unconditionally truncates any playback scheduled past `nowMs`.
   * Must be called on EVERY `input_audio_buffer.speech_started`, never gated by a boolean.
   */
  flushOnBargeIn(nowMs: number): BargeInFlushResult {
    const beforeRemaining = this.remainingBufferedMs(nowMs);
    if (beforeRemaining <= 0) {
      return { flushedAtMs: nowMs, droppedMs: 0, hadActiveAudio: false };
    }

    const kept: AudibleAudioSegment[] = [];
    for (const seg of this.segments) {
      if (seg.endMs <= nowMs) {
        kept.push(seg);
      } else if (seg.startMs < nowMs && seg.endMs > nowMs) {
        const audibleMs = Math.max(0, nowMs - seg.startMs);
        // Align to 2-byte PCM16 sample boundary
        const keepBytes = Math.min(
          seg.pcm16.byteLength,
          Math.floor((audibleMs * BYTES_PER_MS_24K_PCM16) / 2) * 2
        );
        if (keepBytes > 0) {
          kept.push({
            startMs: seg.startMs,
            endMs: seg.startMs + keepBytes / BYTES_PER_MS_24K_PCM16,
            pcm16: seg.pcm16.subarray(0, keepBytes),
            responseId: seg.responseId
          });
        }
      }
      // Segments starting >= nowMs are dropped completely
    }

    this.segments = kept;
    this.cursorEndMs = kept.length > 0 ? kept[kept.length - 1]!.endMs : nowMs;
    return {
      flushedAtMs: nowMs,
      droppedMs: Number(beforeRemaining.toFixed(1)),
      hadActiveAudio: true
    };
  }

  remainingBufferedMs(nowMs: number): number {
    return Math.max(0, this.cursorEndMs - nowMs);
  }

  /**
   * Dynamic playback wait timeout: remainingBufferedMs + 5000ms, capped at 90s.
   * Prevents cutting off long multi-clause Agent answers mid-playback.
   */
  computeWaitTimeoutMs(nowMs: number, maxCapMs = 90_000): number {
    return Math.min(maxCapMs, Math.max(5_000, Math.ceil(this.remainingBufferedMs(nowMs) + 5_000)));
  }

  getTailEndMs(): number {
    return this.cursorEndMs;
  }

  exportAudibleSegments(): AudibleAudioSegment[] {
    return this.segments.map((s) => ({ ...s }));
  }

  reset(): void {
    this.segments = [];
    this.cursorEndMs = 0;
  }
}
