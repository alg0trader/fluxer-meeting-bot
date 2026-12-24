import assert from 'node:assert/strict';
import { test } from 'node:test';
import { elapsed, formatDate, splitMessage } from '../src/format.js';

test('elapsed', () => assert.equal(elapsed(3_725_000), '1:02:05'));

test('splitMessage stays under the limit and keeps every word', () => {
  const text = Array.from({ length: 900 }, (_, i) => `word${i}${i % 40 ? '' : '\n'}`).join(' ');
  const parts = splitMessage(text, 500);
  assert.ok(parts.every((p) => p.length <= 500));
  assert.deepEqual(parts.join(' ').split(/\s+/), text.split(/\s+/));
  assert.deepEqual(splitMessage('x'.repeat(1200), 500).map((p) => p.length), [500, 500, 200]);
});

test('formatDate names the time zone, including daylight saving', () => {
  const format = (iso) => formatDate(new Date(iso), 'US/Mountain').replace(/\s/g, ' ');
  assert.equal(format('2026-12-24T04:37:00Z'), 'Dec 23, 2026, 9:37 PM MST');
  assert.equal(format('2026-07-01T18:00:00Z'), 'Jul 1, 2026, 12:00 PM MDT');
});
