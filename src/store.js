import fs from 'node:fs/promises';
import path from 'node:path';
import { encodeWav } from './audio.js';

/**
 * One meeting on disk:
 *   meta.json         who/where/when, and state: recording -> ended -> done
 *   pending/*.wav     utterances not transcribed yet (deleted once they are)
 *   transcript.jsonl  one line per transcribed utterance
 *   notes.md          the finished notes
 * Everything is written before it is relied on, so a crash loses at most the current sentence.
 */
export class MeetingStore {
  constructor(dir, meta) {
    this.dir = dir;
    this.meta = meta;
    this.pendingDir = path.join(dir, 'pending');
    this.transcriptPath = path.join(dir, 'transcript.jsonl');
  }

  static async create(root, meta) {
    const store = new MeetingStore(path.join(root, `${meta.startedAt}-${meta.channelId}`), {
      ...meta,
      state: 'recording',
    });
    await fs.mkdir(store.pendingDir, { recursive: true });
    await store.update({});
    return store;
  }

  /** Meetings that were interrupted before their notes were posted. */
  static async unfinished(root) {
    await fs.mkdir(root, { recursive: true });
    const stores = [];
    for (const name of (await fs.readdir(root)).sort()) {
      const dir = path.join(root, name);
      try {
        const meta = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8'));
        if (meta.state !== 'done') stores.push(new MeetingStore(dir, meta));
      } catch (err) {
        console.warn(`skipping ${dir}: ${err.message}`);
      }
    }
    return stores;
  }

  async update(changes) {
    Object.assign(this.meta, changes);
    const file = path.join(this.dir, 'meta.json');
    await fs.writeFile(`${file}.tmp`, JSON.stringify(this.meta, null, 2));
    await fs.rename(`${file}.tmp`, file);
  }

  /** The file name carries the start time and speaker, so pending audio needs no index. */
  async addUtterance({ startedAt, userId, samples }) {
    const name = `${String(Math.round(startedAt)).padStart(15, '0')}_${userId}.wav`;
    const file = path.join(this.pendingDir, name);
    await fs.writeFile(`${file}.tmp`, encodeWav(samples));
    await fs.rename(`${file}.tmp`, file);
  }

  async pending() {
    const names = await fs.readdir(this.pendingDir);
    return names
      .filter((n) => n.endsWith('.wav'))
      .sort()
      .map((name) => {
        const [at, userId] = name.slice(0, -4).split('_');
        return { name, at: Number(at), userId };
      });
  }

  readAudio(item) {
    return fs.readFile(path.join(this.pendingDir, item.name));
  }

  async complete(item, line) {
    if (line) await fs.appendFile(this.transcriptPath, `${JSON.stringify({ id: item.name, ...line })}\n`);
    await fs.rm(path.join(this.pendingDir, item.name), { force: true });
  }

  /** Transcript lines in the order they were spoken. */
  async lines() {
    let raw = '';
    try {
      raw = await fs.readFile(this.transcriptPath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const byId = new Map(); // a crash between append and delete can transcribe one twice
    for (const text of raw.split('\n')) {
      if (!text) continue;
      try {
        const line = JSON.parse(text);
        byId.set(line.id, line);
      } catch {
        console.warn(`ignoring a damaged transcript line in ${this.dir}`);
      }
    }
    return [...byId.values()].sort((a, b) => a.at - b.at);
  }

  saveNotes(markdown) {
    return fs.writeFile(path.join(this.dir, 'notes.md'), markdown);
  }
}
