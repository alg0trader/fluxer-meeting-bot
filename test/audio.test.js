import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAMPLE_RATE, Segmenter, encodeWav } from '../src/audio.js';

const FRAME = SAMPLE_RATE / 100; // 10 ms
const loud = () => new Int16Array(FRAME).fill(3000);
const quiet = () => new Int16Array(FRAME);

function harness() {
  const out = [];
  const segmenter = new Segmenter((u) => out.push(u));
  let now = 1_000_000;
  const feed = (make, ms) => {
    for (let i = 0; i < ms / 10; i++) segmenter.push(make(), (now += 10));
  };
  return { out, segmenter, feed, clock: () => now };
}

test('splits speech at pauses and keeps audio from just before it', () => {
  const { out, feed } = harness();
  feed(quiet, 2000);
  feed(loud, 1000);
  feed(quiet, 1000);
  feed(loud, 500);
  feed(quiet, 1000);
  assert.equal(out.length, 2);
  const ms = (out[0].samples.length / SAMPLE_RATE) * 1000;
  assert.ok(ms >= 2050 && ms <= 2150, `${ms} ms`); // 300 preroll + 1000 + 800
  assert.ok(Math.abs(out[0].startedAt - 1_001_700) <= 20, `${out[0].startedAt}`);
});

test('ignores silence and short clicks', () => {
  const { out, feed } = harness();
  feed(quiet, 3000);
  feed(loud, 50);
  feed(quiet, 2000);
  assert.equal(out.length, 0);
});

test('short pauses do not split a sentence', () => {
  const { out, feed } = harness();
  feed(loud, 500);
  feed(quiet, 400);
  feed(loud, 500);
  feed(quiet, 1000);
  assert.equal(out.length, 1);
});

test('non-stop speech is cut without losing samples', () => {
  const { out, feed, segmenter } = harness();
  feed(loud, 60_000);
  segmenter.flush();
  assert.equal(out.length, 3);
  assert.equal(out.reduce((n, u) => n + u.samples.length, 0), 60 * SAMPLE_RATE);
});

test('muting mid-sentence still ends the utterance', () => {
  const { out, feed, segmenter, clock } = harness();
  feed(loud, 500);
  segmenter.tick(clock() + 500);
  assert.equal(out.length, 0);
  segmenter.tick(clock() + 900);
  assert.equal(out.length, 1);
});

test('encodes a valid WAV header', () => {
  const wav = encodeWav(new Int16Array([1, -1]));
  assert.equal(wav.length, 48);
  assert.equal(wav.toString('latin1', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), SAMPLE_RATE);
  assert.equal(wav.readUInt32LE(40), 4);
  assert.equal(wav.readInt16LE(46), -1);
});
