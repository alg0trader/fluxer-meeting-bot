/** All audio inside the bot is 16 kHz mono 16-bit PCM, which is what Whisper wants. */
export const SAMPLE_RATE = 16_000;

const PREROLL_MS = 300; // kept from before speech starts, so first syllables survive
const SILENCE_MS = 800; // a pause this long ends an utterance
const MIN_SPEECH_MS = 200; // shorter blips are clicks and bumps
const MAX_UTTERANCE_MS = 25_000; // Whisper works in 30 s windows

export function rms(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}

const toMs = (sampleCount) => (sampleCount / SAMPLE_RATE) * 1000;

/** Splits one speaker's audio stream into utterances at pauses. */
export class Segmenter {
  /** @param {(utterance: {startedAt: number, samples: Int16Array}) => void} onUtterance */
  constructor(onUtterance, threshold = 300) {
    this.onUtterance = onUtterance;
    this.threshold = threshold;
    this.preroll = [];
    this.#reset();
  }

  #reset() {
    this.frames = [];
    this.startedAt = null;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.totalMs = 0;
    this.lastFrameAt = 0;
  }

  push(samples, now = Date.now()) {
    const ms = toMs(samples.length);
    const loud = rms(samples) >= this.threshold;

    if (this.startedAt === null) {
      this.preroll.push(samples);
      let prerollMs = this.preroll.reduce((n, f) => n + toMs(f.length), 0);
      while (this.preroll.length > 1 && prerollMs > PREROLL_MS) {
        prerollMs -= toMs(this.preroll.shift().length);
      }
      if (!loud) return;
      this.frames = this.preroll;
      this.preroll = [];
      this.totalMs = prerollMs;
      this.startedAt = now - prerollMs;
    } else {
      this.frames.push(samples);
      this.totalMs += ms;
    }

    this.lastFrameAt = now;
    if (loud) {
      this.speechMs += ms;
      this.silenceMs = 0;
    } else {
      this.silenceMs += ms;
    }
    if (this.silenceMs >= SILENCE_MS || this.totalMs >= MAX_UTTERANCE_MS) this.flush();
  }

  /** Frames stop arriving when someone mutes, so silence must also be noticed by clock. */
  tick(now = Date.now()) {
    if (this.startedAt !== null && now - this.lastFrameAt >= SILENCE_MS) this.flush();
  }

  flush() {
    const { frames, startedAt, speechMs } = this;
    this.#reset();
    this.preroll = [];
    if (startedAt === null || speechMs < MIN_SPEECH_MS) return;
    const samples = new Int16Array(frames.reduce((n, f) => n + f.length, 0));
    let offset = 0;
    for (const frame of frames) {
      samples.set(frame, offset);
      offset += frame.length;
    }
    this.onUtterance({ startedAt, samples });
  }
}

export function encodeWav(samples) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
