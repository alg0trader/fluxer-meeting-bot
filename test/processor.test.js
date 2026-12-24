import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

let whisper;
let respond;
let Processor;
let MeetingStore;
let root;

before(async () => {
  whisper = http.createServer((req, res) => {
    req.resume().on('end', () => {
      const [status, body] = respond();
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise((r) => whisper.listen(0, '127.0.0.1', r));
  process.env.WHISPER_URL = `http://127.0.0.1:${whisper.address().port}`;
  process.env.ANTHROPIC_API_KEY = '';
  ({ Processor } = await import('../src/meeting.js'));
  ({ MeetingStore } = await import('../src/store.js'));
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-'));
});
after(async () => {
  whisper.close();
  await fs.rm(root, { recursive: true, force: true });
});

function fakeClient() {
  const sent = [];
  const people = { 1: ['Ann', false], 2: ['Ben', false], 3: ['MusicBot', true] };
  const members = {
    resolve: async (id) => ({ displayName: people[id][0], user: { bot: people[id][1] } }),
  };
  return {
    sent,
    guilds: { resolve: async () => ({ members }) },
    channels: { send: async (channelId, payload) => sent.push({ channelId, ...payload }) },
  };
}

const samples = new Int16Array(1600);
const newStore = (startedAt) =>
  MeetingStore.create(root, { startedAt, channelId: 'v', guildId: 'g', textChannelId: 't', title: 'Standup' });

test('posts ordered, named notes, skips bots and deletes the audio', async () => {
  const store = await newStore(1000);
  await store.addUtterance({ startedAt: 63_000, userId: '2', samples });
  await store.addUtterance({ startedAt: 3000, userId: '1', samples });
  await store.addUtterance({ startedAt: 4000, userId: '3', samples });
  let n = 0;
  respond = () => [200, { text: ` line ${++n} ` }];
  const client = fakeClient();
  await new Processor(client, store).finish();

  assert.equal(client.sent.length, 1);
  const [message] = client.sent;
  assert.equal(message.channelId, 't');
  assert.deepEqual(message.allowedMentions, { parse: [] });
  assert.match(message.files[0].data.toString(), /\[0:00:02\] Ann: line 1\n\[0:01:02\] Ben: line 2$/);
  assert.deepEqual(await store.pending(), []);
  assert.equal(store.meta.state, 'done');
});

test('notes go to the chosen channel, or back here if it refuses', async () => {
  const settings = { notesChannel: () => 'n' };
  respond = () => [200, { text: 'hello' }];

  const store = await newStore(1500);
  await store.addUtterance({ startedAt: 1600, userId: '1', samples });
  const client = fakeClient();
  await new Processor(client, store, { settings }).finish();
  assert.deepEqual(client.sent.map((m) => [m.channelId, Boolean(m.files)]), [['n', true], ['t', false]]);

  const store2 = await newStore(1501);
  await store2.addUtterance({ startedAt: 1600, userId: '1', samples });
  const client2 = fakeClient();
  const send = client2.channels.send;
  client2.channels.send = async (id, payload) => {
    if (id === 'n') throw new Error('Missing Permissions');
    return send(id, payload);
  };
  await new Processor(client2, store2, { settings }).finish();
  assert.deepEqual(client2.sent.map((m) => [m.channelId, Boolean(m.files)]), [['t', true], ['t', false]]);
  assert.equal(store2.meta.state, 'done');
});

test('an interrupted meeting is found again and finished', async () => {
  const store = await newStore(2000);
  await store.addUtterance({ startedAt: 2500, userId: '1', samples });
  const [found, ...others] = await MeetingStore.unfinished(root);
  assert.equal(others.length, 0);
  respond = () => [200, { text: 'recovered' }];
  const client = fakeClient();
  await new Processor(client, found).finish();
  assert.match(client.sent[0].files[0].data.toString(), /recovered/);
  assert.deepEqual(await MeetingStore.unfinished(root), []);
});

test('audio that cannot be transcribed is kept and reported', async () => {
  const store = await newStore(3000);
  await store.addUtterance({ startedAt: 3500, userId: '1', samples });
  respond = () => [500, { error: 'broken' }];
  const client = fakeClient();
  await new Processor(client, store, { retryMs: 1 }).finish();
  assert.match(client.sent[0].content, /1 audio clip\(s\) could not be transcribed/);
  assert.equal((await store.pending()).length, 1);
});
