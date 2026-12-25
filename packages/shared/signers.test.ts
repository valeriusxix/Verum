import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, stringToBytes } from 'viem';
import { SIGNER_SOURCES, signerRulesKey, signerSourcesFor, signersInLog, type SignerSource } from './signers';

const topic = (hex: string) => `0x${hex.padStart(64, '0')}`;
const word = (n: number) => n.toString(16).padStart(64, '0');
const source = (project: string, event: string): SignerSource =>
  SIGNER_SOURCES.find((s) => s.project === project && s.event.startsWith(`${event}(`))!;

test('every reviewed event: topic0 is the hash of its signature, addresses are lowercase, people are indexed topics', () => {
  for (const s of SIGNER_SOURCES) {
    assert.equal(s.topic0, keccak256(stringToBytes(s.event)), s.event);
    assert.match(s.contract, /^0x[0-9a-f]{40}$/);
    assert.ok(s.people.length > 0 && s.people.every((i) => i >= 1 && i <= 3));
    assert.ok(s.proof.length > 20, 'says what the contract checked');
  }
});

test('the list goes by address: the same event from any other contract names nobody', () => {
  assert.equal(signerSourcesFor('0x000000000000000000000000000000000000dead').length, 0);
  assert.equal(signerRulesKey('0x000000000000000000000000000000000000dead'), null);
  const veriga = source('Veriga', 'ExecutedForwardRequest').contract;
  assert.equal(signerSourcesFor(veriga.toUpperCase().replace('0X', '0x')).length, 1, 'any letter case');
});

test('a co-signed sale names the shop and the customer; a direct payment names nobody', () => {
  const s = source('Veriga', 'PaymentRecorded');
  const log = (method: number) => ({
    topics: [s.topic0, topic('7'), topic('aa'.repeat(20)), topic('BB'.repeat(20))],
    // amount, ref, time, currency, method, points
    data: `0x${[500, 1, 2, 0, method, 0].map(word).join('')}`,
  });
  assert.deepEqual(signersInLog(s, log(2)), [`0x${'aa'.repeat(20)}`, `0x${'bb'.repeat(20)}`]);
  assert.deepEqual(signersInLog(s, log(0)), []);
  assert.deepEqual(signersInLog(s, { ...log(2), data: '0x' }), [], 'no data: not a confirmed sale');
});

test('a wrong event, an empty topic, the zero address or a non-address names nobody', () => {
  const s = source('Tapname', 'UserOperationEvent');
  const at = (person: string | null, t0 = s.topic0) => signersInLog(s, { topics: [t0, topic('1'), person, topic('0')], data: '0x' });
  assert.deepEqual(at(topic('cc'.repeat(20))), [`0x${'cc'.repeat(20)}`]);
  assert.deepEqual(at(topic('cc'.repeat(20)), topic('1')), []);
  assert.deepEqual(at(null), []);
  assert.deepEqual(at(topic('0')), []);
  assert.deepEqual(at(`0x${'f'.repeat(64)}`), []);
});

test('the rules key changes with the rules, so a changed rule re-reads the contract', () => {
  const keys = [...new Set(SIGNER_SOURCES.map((s) => s.contract))].map((c) => signerRulesKey(c));
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(signerRulesKey(source('Veriga', 'PaymentRecorded').contract), '0xe02b64ad:2+3:4=2:key');
});
