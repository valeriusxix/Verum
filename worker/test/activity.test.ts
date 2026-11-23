import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketByDay, daysToCount } from '../src/activity';
import { DAY_MS } from '../src/metrics/model';

test('activity: missing days and days counted too soon after they ended are re-counted', () => {
  const d = 20_000;
  const stored = new Map([
    [d, (d + 1) * DAY_MS + 5 * 3_600_000], // counted 5 h after the day ended: settled
    [d + 1, (d + 2) * DAY_MS + 3_600_000], // counted 1 h after: re-count
  ]);
  assert.deepEqual(daysToCount([d, d + 1, d + 2], stored), [d + 1, d + 2]);
});

test('activity: rows bucket into UTC days, each hash once, days outside the set ignored', () => {
  const d = 20_000;
  const ts = (day: number, h: number) => String((day * DAY_MS) / 1000 + h * 3600);
  const rows = [
    { hash: '0xA', timeStamp: ts(d, 1) },
    { hash: '0xa', timeStamp: ts(d, 1) }, // page overlap: same tx
    { hash: '0xb', timeStamp: ts(d, 23) },
    { hash: '0xc', timeStamp: ts(d + 1, 0) },
    { hash: '0xd', timeStamp: ts(d + 5, 0) },
  ];
  assert.deepEqual([...bucketByDay(rows, new Set([d, d + 1, d + 2]))], [[d, 2], [d + 1, 1], [d + 2, 0]]);
});
