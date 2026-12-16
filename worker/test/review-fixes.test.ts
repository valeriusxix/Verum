import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sentTxState } from '../src/attester';
import { BACKFILL_RETRY_MS, backfillOrder } from '../src/scheduler';

const NOW = Date.parse('2026-12-16T12:00:00Z');

test('backfill order: recently failed contracts wait; failed ones go behind the rest', () => {
  const rows = [
    { address: '0xaa', status: 'error', updated_at: new Date(NOW - 60_000) }, // failed a minute ago: waits
    { address: '0xab', status: 'error', updated_at: new Date(NOW - BACKFILL_RETRY_MS - 1) }, // retry, but last
    { address: '0xac', status: 'queued', updated_at: new Date(NOW - 5_000) },
    { address: '0xad', status: null, updated_at: null },
  ];
  assert.deepEqual(backfillOrder(rows, NOW), ['0xac', '0xad', '0xab']);
});

test('backfill order: two contracts that always fail no longer hold both slots', () => {
  const rows = [
    { address: '0x01', status: 'error', updated_at: new Date(NOW - 1000) },
    { address: '0x02', status: 'error', updated_at: new Date(NOW - 1000) },
    { address: '0x03', status: 'queued', updated_at: null },
  ];
  assert.deepEqual(backfillOrder(rows, NOW).slice(0, 2), ['0x03']);
});

const client = (receipt: 'success' | 'reverted' | null, known: boolean) => ({
  publicClient: {
    getTransactionReceipt: async () => {
      if (!receipt) throw new Error('not found');
      return { status: receipt };
    },
    getTransaction: async () => {
      if (!known) throw new Error('not found');
      return {};
    },
  } as never,
});

test('sent tx state: mined, reverted, still pending or dropped', async () => {
  const h = `0x${'1'.repeat(64)}` as const;
  assert.equal(await sentTxState(client('success', true), h), 'success');
  assert.equal(await sentTxState(client('reverted', true), h), 'reverted');
  assert.equal(await sentTxState(client(null, true), h), 'pending');
  assert.equal(await sentTxState(client(null, false), h), 'dropped');
});
