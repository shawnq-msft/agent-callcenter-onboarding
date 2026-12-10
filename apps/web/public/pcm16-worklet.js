/**
 * Browser AudioWorklet processors for full-duplex 24kHz PCM16 streaming with Azure Voice Live.
 * - pcm16-capture-processor: downsamples mic Float32 to 24kHz Int16 PCM in 100ms (2400-sample) chunks
 * - pcm16-playback-processor: jitter-free ring buffer for 24kHz Int16 PCM with instant barge-in flush
 */

class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetSampleRate = (options && options.processorOptions && options.processorOptions.targetSampleRate) || 24000;
    this.chunkSamples = Math.round(this.targetSampleRate * 0.1); // 100ms = 2400 samples
    this.ratio = sampleRate / this.targetSampleRate;
    this.buffer = [];
    this.resampleOffset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }
    const channel = input[0];
    let pos = this.resampleOffset;
    while (pos < channel.length) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = channel[idx] || 0;
      const s1 = idx + 1 < channel.length ? channel[idx + 1] : s0;
      const sample = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      this.buffer.push(clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767));
      pos += this.ratio;
    }
    this.resampleOffset = pos - channel.length;

    while (this.buffer.length >= this.chunkSamples) {
      const slice = this.buffer.splice(0, this.chunkSamples);
      const pcm = new Int16Array(slice.length);
      let sumSq = 0;
      for (let i = 0; i < slice.length; i++) {
        pcm[i] = slice[i];
        sumSq += slice[i] * slice[i];
      }
      const rms = Math.sqrt(sumSq / slice.length);
      this.port.postMessage({ type: "pcm", buffer: pcm.buffer, rms }, [pcm.buffer]);
    }
    return true;
  }
}

class Pcm16PlaybackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sourceSampleRate = (options && options.processorOptions && options.processorOptions.sourceSampleRate) || 24000;
    this.step = this.sourceSampleRate / sampleRate;
    this.queue = [];
    this.currentChunk = null;
    this.readPos = 0;
    this.wasPlaying = false;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === "flush") {
        this.queue = [];
        this.currentChunk = null;
        this.readPos = 0;
        if (this.wasPlaying) {
          this.wasPlaying = false;
          this.port.postMessage({ type: "playback_state", playing: false });
        }
      } else if (msg.type === "pcm" && msg.samples) {
        const int16 = new Int16Array(msg.samples);
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
          float32[i] = int16[i] / 32768;
        }
        this.queue.push(float32);
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const channel = out[0];
    let emittedAudio = false;

    for (let i = 0; i < channel.length; i++) {
      if (!this.currentChunk || this.readPos >= this.currentChunk.length) {
        if (this.queue.length > 0) {
          this.currentChunk = this.queue.shift();
          this.readPos = 0;
        } else {
          this.currentChunk = null;
          channel[i] = 0;
          continue;
        }
      }
      const idx = Math.floor(this.readPos);
      const frac = this.readPos - idx;
      const s0 = this.currentChunk[idx] || 0;
      const s1 = idx + 1 < this.currentChunk.length ? this.currentChunk[idx + 1] : s0;
      channel[i] = s0 + (s1 - s0) * frac;
      this.readPos += this.step;
      emittedAudio = true;
    }

    if (emittedAudio !== this.wasPlaying) {
      this.wasPlaying = emittedAudio;
      this.port.postMessage({ type: "playback_state", playing: emittedAudio });
    }
    return true;
  }
}

registerProcessor("pcm16-capture-processor", Pcm16CaptureProcessor);
registerProcessor("pcm16-playback-processor", Pcm16PlaybackProcessor);
