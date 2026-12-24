import { setTimeout as sleep } from 'node:timers/promises';
import { parseParticipantUserId } from '@fluxerjs/voice';
import { config } from './config.js';
import { formatDate, formatTranscript, splitMessage } from './format.js';
import { listenToRoom } from './listener.js';
import { summariesEnabled, summarize } from './summarize.js';
import { transcribe } from './transcribe.js';

const CAPTION_INTERVAL_MS = 3_000;
const REJOIN_DELAYS_MS = [1_000, 5_000, 15_000, 30_000];
const TRANSCRIBE_ATTEMPTS = 4;
const TRANSCRIBE_RETRY_MS = 4_000; // doubles each time

/** Works through a meeting's audio, then writes and posts the notes. Also used after a crash. */
export class Processor {
  constructor(client, store, { captions = false, settings = null, retryMs = TRANSCRIBE_RETRY_MS } = {}) {
    this.client = client;
    this.store = store;
    this.captions = captions;
    this.settings = settings;
    this.retryMs = retryMs;
    this.captionQueue = [];
    this.people = new Map();
    this.failed = new Set();
    this.running = null;
  }

  /** Post where the meeting was started, unless another channel is given. */
  async post(content, { channelId = this.store.meta.textChannelId, ...extra } = {}) {
    // Speech and names must never ping anyone.
    return this.client.channels.send(channelId, { content, allowedMentions: { parse: [] }, ...extra });
  }

  /** Post the notes in the community's notes channel, or here if that isn't possible. */
  async #postNotes(parts, file) {
    const send = async (channelId) => {
      for (const part of parts.slice(0, -1)) await this.post(part, { channelId });
      await this.post(parts.at(-1), { channelId, files: [file] });
    };
    const { guildId, textChannelId } = this.store.meta;
    const notesChannelId = this.settings?.notesChannel(guildId) ?? textChannelId;
    if (notesChannelId === textChannelId) return send(textChannelId);
    try {
      await send(notesChannelId);
    } catch (err) {
      console.error(`could not post notes in ${notesChannelId}`, err);
      await send(textChannelId);
      await this.post(`⚠️ I couldn't post in <#${notesChannelId}>, so the notes are here instead.`).catch(() => {});
      return;
    }
    await this.post(`📝 Notes posted in <#${notesChannelId}>.`).catch(() => {});
  }

  async person(userId) {
    if (this.people.has(userId)) return this.people.get(userId);
    try {
      const guild = await this.client.guilds.resolve(this.store.meta.guildId);
      const member = await guild.members.resolve(userId);
      const person = { name: member.displayName, bot: member.user.bot };
      this.people.set(userId, person);
      return person;
    } catch (err) {
      console.warn(`could not look up user ${userId}: ${err.message}`);
      return { name: `User ${userId}`, bot: false }; // not cached, so it is retried
    }
  }

  /** Transcribe everything waiting on disk, one at a time. Safe to call at any moment. */
  drain() {
    this.running ??= this.#drain().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async #drain() {
    for (;;) {
      const item = (await this.store.pending()).find((i) => !this.failed.has(i.name));
      if (!item) return;
      const person = await this.person(item.userId);
      if (person.bot) {
        await this.store.complete(item);
        continue;
      }
      const text = await this.#transcribe(item);
      if (text === null) continue;
      await this.store.complete(item, text && { at: item.at, userId: item.userId, speaker: person.name, text });
      if (text && this.captions) this.captionQueue.push(`**${person.name}:** ${text}`);
    }
  }

  async #transcribe(item) {
    const wav = await this.store.readAudio(item);
    for (let attempt = 1; ; attempt++) {
      try {
        return await transcribe(wav);
      } catch (err) {
        console.error(`transcription attempt ${attempt} failed for ${item.name}: ${err.message}`);
        if (attempt >= TRANSCRIBE_ATTEMPTS) {
          this.failed.add(item.name); // the audio stays on disk
          return null;
        }
        await sleep(this.retryMs * 2 ** (attempt - 1));
      }
    }
  }

  async postCaptions() {
    if (!this.captionQueue.length) return;
    const text = this.captionQueue.splice(0).join('\n');
    try {
      for (const part of splitMessage(text)) await this.post(part);
    } catch (err) {
      console.error('posting captions failed', err.message); // the transcript still has them
    }
  }

  async finish() {
    const { store } = this;
    await this.drain();
    await this.drain(); // picks up anything added while the first pass was ending
    await this.postCaptions();

    const { title, startedAt } = store.meta;
    const transcript = formatTranscript(await store.lines(), startedAt);
    const missing = this.failed.size
      ? `⚠️ ${this.failed.size} audio clip(s) could not be transcribed. They are kept in \`${store.pendingDir}\`.`
      : '';

    if (!transcript) {
      await this.post(`📝 **${title}**: no speech was transcribed.${missing && `\n${missing}`}`);
      await store.update({ state: 'done' });
      return;
    }

    let summary = '';
    let problem = '';
    if (summariesEnabled) {
      try {
        summary = await summarize({ title, transcript });
      } catch (err) {
        console.error('summary failed', err);
        problem = '⚠️ The AI summary failed, so here is the transcript only.';
      }
    }

    const date = new Date(startedAt);
    const notes = [`# ${title}`, formatDate(date), missing, summary, '## Transcript', transcript]
      .filter(Boolean)
      .join('\n\n');
    await store.saveNotes(notes);

    const heading = `📝 **Notes: ${title}**`;
    const parts = splitMessage([heading, summary, problem, missing].filter(Boolean).join('\n\n'));
    // The sv-SE locale formats as "2026-12-23 21:36", in the configured time zone.
    const name = `notes-${date.toLocaleString('sv-SE').slice(0, 16).replace(/[ :]/g, '-')}.md`;
    await this.#postNotes(parts, { name, data: Buffer.from(notes) });
    await store.update({ state: 'done' });
  }
}

/** A meeting being recorded right now. */
export class Meeting {
  constructor({ client, voice, channel, store, settings, onEnd }) {
    this.client = client;
    this.voice = voice;
    this.channel = channel;
    this.store = store;
    this.onEnd = onEnd;
    this.processor = new Processor(client, store, { captions: config.liveCaptions, settings });
    this.writes = new Set();
    this.stopping = null;
    this.emptySince = null;
  }

  async start() {
    this.onMigrate = (oldConnection, newConnection) => {
      if (oldConnection !== this.connection || this.stopping) return;
      this.#attach(newConnection);
    };
    this.voice.on('connectionMigrate', this.onMigrate);
    try {
      this.#attach(await this.voice.join(this.channel));
    } catch (err) {
      this.#detach();
      throw err;
    }
    this.captionTimer = setInterval(() => this.processor.postCaptions(), CAPTION_INTERVAL_MS);
    this.emptyTimer = setInterval(() => this.#checkEmpty(), 1_000);
  }

  #attach(connection) {
    this.stopListening?.();
    this.stopListening = null;
    this.connection = connection;
    // `room` is private in the library's types; the version is pinned in package.json.
    const listen = () => {
      if (this.connection !== connection || this.stopping || this.stopListening) return;
      this.stopListening = listenToRoom(connection.room, {
        threshold: config.speechThreshold,
        onUtterance: (u) => this.#onUtterance(u),
      });
      console.log(`listening in ${this.channel.id}`);
    };
    connection.on('error', (err) => console.error('voice error', err));
    connection.on('disconnect', () => this.#onDisconnect(connection));
    if (connection.isConnected()) listen();
    else connection.once('ready', listen);
  }

  #onUtterance({ identity, startedAt, samples }) {
    const userId = parseParticipantUserId(identity);
    if (!userId || userId === this.client.user?.id) return;
    const write = this.store
      .addUtterance({ startedAt, userId, samples })
      .then(() => {
        this.processor.drain().catch((err) => console.error('processing audio failed', err));
      })
      .catch((err) => console.error('saving audio failed', err))
      .finally(() => this.writes.delete(write));
    this.writes.add(write);
  }

  async #onDisconnect(connection) {
    if (this.stopping || this.connection !== connection || this.rejoining) return;
    this.rejoining = true;
    this.stopListening?.();
    this.stopListening = null;
    console.warn(`voice connection to ${this.channel.id} dropped`);
    try {
      for (const delay of REJOIN_DELAYS_MS) {
        await sleep(delay);
        // A server migration may have replaced the connection meanwhile.
        if (this.stopping || this.connection !== connection) return;
        try {
          this.#attach(await this.voice.join(this.channel));
          return;
        } catch (err) {
          console.warn('rejoin failed:', err.message);
        }
      }
    } finally {
      this.rejoining = false;
    }
    this.stop('I lost the voice connection and could not get back in.');
  }

  #checkEmpty() {
    const room = this.connection?.room;
    if (!room?.isConnected) return;
    const someoneHere = [...room.remoteParticipants.values()].some((p) => {
      const userId = parseParticipantUserId(p.identity);
      return userId && !this.processor.people.get(userId)?.bot;
    });
    if (someoneHere) {
      this.emptySince = null;
      return;
    }
    this.emptySince ??= Date.now();
    if (Date.now() - this.emptySince >= config.autoStopMs) this.stop('Everyone left the voice channel.');
  }

  #detach() {
    clearInterval(this.captionTimer);
    clearInterval(this.emptyTimer);
    this.voice.off('connectionMigrate', this.onMigrate);
    this.stopListening?.();
    this.stopListening = null;
    this.voice.leaveChannel(this.channel.id);
  }

  /** Stop recording and post the notes. Repeated calls share one result. */
  stop(reason = '') {
    this.stopping ??= this.#stop(reason);
    return this.stopping;
  }

  async #stop(reason) {
    this.#detach();
    this.onEnd();
    try {
      await Promise.all(this.writes);
      await this.store.update({ state: 'ended', endedAt: Date.now() });
      await this.processor
        .post(`⏹️ ${reason ? `${reason} ` : ''}Recording stopped. Writing up the notes…`)
        .catch((err) => console.error('posting failed', err.message));
      await this.processor.finish();
    } catch (err) {
      // State is not "done", so the next start of the bot tries again.
      console.error('finishing the meeting failed', err);
      await this.processor
        .post('⚠️ I could not finish the notes. Nothing is lost: I will retry when I next restart.')
        .catch(() => {});
    }
  }

  /** Bot shutdown: save what was said; the notes are finished on the next start. */
  async suspend() {
    if (this.stopping) return;
    this.stopping = Promise.resolve();
    this.#detach();
    await Promise.all(this.writes);
  }
}
