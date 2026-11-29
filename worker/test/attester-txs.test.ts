import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitAttesterTxs } from '../src/rollup';

const REGISTRY = '0xf5b151fccf3c4b79345643f634f29a584d461390';
const ATTESTER = '0xca2088ddef3d868e56905957600950a840feccc0';

test("attester txs: dropped from the registry's own metrics and counted separately (§9)", () => {
  const txs = [{ primary: ATTESTER }, { primary: '0x7bb1c5aab342892829e7d845bf094ca4a3a12465' }, { primary: ATTESTER }];
  const r = splitAttesterTxs(txs, [REGISTRY]);
  assert.equal(r.attesterTxs, 2);
  assert.deepEqual(r.txs.map((t) => t.primary), ['0x7bb1c5aab342892829e7d845bf094ca4a3a12465']);
});

test('attester txs: other projects are untouched, even if the attester wallet calls them', () => {
  const txs = [{ primary: ATTESTER }, { primary: '0xabc' }];
  const r = splitAttesterTxs(txs, ['0x08cd2e72e156d8563b4351eb4065c262a9f553ef']);
  assert.equal(r.attesterTxs, 0);
  assert.equal(r.txs.length, 2);
});
