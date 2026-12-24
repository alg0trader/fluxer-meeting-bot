import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.ANTHROPIC_API_KEY = '';
process.env.AUTO_STOP_SECONDS = '1';
const { Meeting } = await import('../src/meeting.js');
const { MeetingStore } = await import('../src/store.js');

class FakeRoom extends EventEmitter {
  remoteParticipants = new Map();
  isConnected = true;
}
class FakeConnection extends EventEmitter {
  room = new FakeRoom();
  isConnected() {
    return this.room.isConnected;
  }
}
class FakeVoice extends EventEmitter {
  joined = [];
  left = [];
  async join() {
    this.joined.push(new FakeConnection());
    return this.joined.at(-1);
  }
  leaveChannel(id) {
    this.left.push(id);
  }
}

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'meeting-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sent = [];
  const client = { channels: { send: async (_id, payload) => sent.push(payload.content) } };
  const store = await MeetingStore.create(root, { startedAt: 1, channelId: 'v', textChannelId: 't', title: 'T' });
  const voice = new FakeVoice();
  let ended = 0;
  const meeting = new Meeting({ client, voice, channel: { id: 'v' }, store, onEnd: () => ended++ });
  await meeting.start();
  return { root, sent, store, voice, meeting, ended: () => ended };
}

const listening = (connection) => connection.room.listenerCount('trackSubscribed') === 1;

test('rejoins after a drop, and stopping twice posts once', async (t) => {
  const { sent, store, voice, meeting, ended } = await setup(t);
  const [first] = voice.joined;
  assert.ok(listening(first));

  first.room.isConnected = false;
  first.emit('disconnect');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(voice.joined.length, 2);
  assert.ok(!listening(first));
  assert.ok(listening(voice.joined[1]));

  await Promise.all([meeting.stop(), meeting.stop()]);
  assert.equal(ended(), 1);
  assert.deepEqual(voice.left, ['v']);
  assert.ok(!listening(voice.joined[1]));
  assert.equal(sent.length, 2); // "stopped" and "no speech"
  assert.equal(store.meta.state, 'done');
});

test('leaves by itself once everyone has gone', async (t) => {
  const { store, voice, ended } = await setup(t);
  const { remoteParticipants } = voice.joined[0].room;
  remoteParticipants.set('user_5_x', { identity: 'user_5_x', trackPublications: new Map() });
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(ended(), 0);
  remoteParticipants.clear();
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(ended(), 1);
  assert.deepEqual(voice.left, ['v']);
  assert.equal(store.meta.state, 'done');
});

test('follows a voice server migration', async (t) => {
  const { voice, meeting } = await setup(t);
  const moved = new FakeConnection();
  moved.room.isConnected = false;
  voice.emit('connectionMigrate', voice.joined[0], moved);
  assert.ok(!listening(moved));
  moved.room.isConnected = true;
  moved.emit('ready');
  assert.ok(listening(moved));
  await meeting.stop();
});

test('shutting down leaves the meeting to be finished later', async (t) => {
  const { root, sent, voice, meeting } = await setup(t);
  await meeting.suspend();
  assert.deepEqual(voice.left, ['v']);
  assert.deepEqual(sent, []);
  assert.equal((await MeetingStore.unfinished(root)).length, 1);
});
