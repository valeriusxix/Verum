import { test } from 'node:test';
import assert from 'node:assert/strict';
import { milestoneClockStart } from '@verum/shared';
import { milestoneOpen, sealableDay, withGasHeadroom } from '../src/attester';
import { DAY_MS, dayIndex } from '../src/metrics/model';

test('attester seals the day that ended, from 00:05 UTC', () => {
  const nov27 = dayIndex(Date.parse('2026-11-27T00:00:00Z'));
  assert.equal(sealableDay(Date.parse('2026-11-27T00:04:59Z')), nov27 - 2); // too early: still 25 Nov
  assert.equal(sealableDay(Date.parse('2026-11-27T00:05:00Z')), nov27 - 1); // 26 Nov
  assert.equal(sealableDay(Date.parse('2026-11-27T13:40:00Z')), nov27 - 1); // right after the deploy: 26 Nov
});

test('milestones can be marked until winners date + window', () => {
  const end = Date.parse('2026-12-10T00:00:00Z') + 90 * DAY_MS;
  assert.equal(milestoneOpen(Date.parse('2026-11-27T12:00:00Z'), 90), true);
  assert.equal(milestoneOpen(end - 1, 90), true);
  assert.equal(milestoneOpen(end, 90), false);
});

test('gas headroom: 1.25x the eth_estimateGas answer (a Seal is ~52.6k on QIE mainnet)', () => {
  assert.equal(withGasHeadroom(52_632n), 65_790n);
  assert.ok(withGasHeadroom(52_632n) > 22_300n, 'never the 22,300 eth_fillTransaction answer');
});

test('milestone clock: starts on the registration day, never before the winners date', () => {
  assert.equal(milestoneClockStart(null), '2026-12-10');
  assert.equal(milestoneClockStart('2026-11-27T08:25:00Z'), '2026-12-10', 'registered during the hackathon: winners date');
  assert.equal(milestoneClockStart('2027-01-20T15:00:00Z'), '2027-01-20', 'late registrant: its own day');
  const late = milestoneClockStart('2027-01-20T15:00:00Z');
  const end = Date.parse('2027-01-20T00:00:00Z') + 90 * DAY_MS;
  assert.equal(milestoneOpen(end - 1, 90, late), true, 'a late registrant gets the full 90 days');
  assert.equal(milestoneOpen(end, 90, late), false);
  assert.equal(milestoneOpen(Date.parse('2027-03-15T00:00:00Z'), 90), false, 'the winners-date clock would already be over');
});
