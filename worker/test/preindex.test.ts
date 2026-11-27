import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByCreator, slugify, uniqueSlug } from '../src/preindex';

test('preindex: one page per creator, named after its busiest contract; factory-made stand alone', () => {
  const g = groupByCreator([
    { address: '0xa', name: 'UniswapV2Pair', creator: '0xc1', txCount: 90 },
    { address: '0xb', name: 'QIEDEX Router', creator: '0xc1', txCount: 900 },
    { address: '0xd', name: 'Lonely', creator: null, txCount: 5 },
  ]);
  assert.equal(g.length, 2);
  assert.equal(g[0]!.name, 'QIEDEX Router');
  assert.deepEqual(g[0]!.contracts.map((c) => c.address), ['0xb', '0xa']);
  assert.equal(g[1]!.creator, null);
});

test('preindex: slugs are valid, short and unique', () => {
  assert.equal(slugify('QIEDEX Router'), 'qiedex-router');
  assert.equal(slugify('Ω'), 'contract-qie');
  assert.equal(slugify('A'.repeat(60)).length, 32);
  assert.equal(uniqueSlug('qiedex', new Set(['qiedex', 'qiedex-2'])), 'qiedex-3');
  assert.equal(uniqueSlug('x'.repeat(32), new Set(['x'.repeat(32)])), `${'x'.repeat(30)}-2`);
});

test('preindex: generic names (wrapped coins, test tokens, proxies) never name a page if a real one exists', () => {
  const g = groupByCreator([
    { address: '0x1', name: 'WQIE', creator: '0xc', txCount: 8 },
    { address: '0x2', name: 'PayEndpoint', creator: '0xc', txCount: 8 },
    { address: '0x3', name: 'SimpleERC20', creator: '0xd', txCount: 3 },
  ]);
  assert.deepEqual(g.map((x) => x.name), ['PayEndpoint', 'SimpleERC20']);
});
