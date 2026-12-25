/**
 * People who act without sending the transaction (25 Dec 2026).
 *
 * Some apps pay the gas: the person signs on their phone, and the app's own server sends the tx.
 * Counting the sender then counts that server, once, in place of everyone who signed. For the
 * contracts below Verum reads the people from the contract's own event instead.
 *
 * The list is by contract ADDRESS and reviewed by hand, never by event name alone. Anyone can deploy
 * a contract that emits a look-alike event with made-up addresses; on an address that isn't listed
 * here such an event changes nothing, and the tx counts for its sender as before. To add one: read
 * the verified source, confirm what the contract checks before it emits the event, and say so in `proof`.
 *
 * What this proves: each counted account approved its action, checked on-chain. What it can't prove:
 * that two accounts are two people. New keys are free to make, so the filter treats accounts that
 * never sent a tx of their own more strictly (ORGANIC_FILTER.burst.minGasFree, metrics.ts).
 */

/**
 * - `key`: an address whose signature the contract verified (ERC-2771 forwarder, co-signed action).
 * - `smart_account`: an ERC-4337 account; the EntryPoint makes the account check its owner's signature.
 * - `payee`: who a one-time key was used for. The key signs for a single transfer and is then thrown
 *   away, so it stands for nobody; the address it pays is the person.
 */
export type SignerVia = 'key' | 'smart_account' | 'payee';

export interface SignerSource {
  /** The contract that emits the event (lowercase). */
  readonly contract: string;
  readonly project: string;
  /** Canonical event signature; `topic0` is its keccak256 (checked in signers.test.ts). */
  readonly event: string;
  readonly topic0: string;
  /** Which indexed topics hold a person (1–3). */
  readonly people: readonly number[];
  /** Only read the log when this 32-byte data word equals the value. */
  readonly onlyIf?: { readonly dataWord: number; readonly equals: number };
  readonly via: SignerVia;
  /** What the contract checks before it emits the event. Shown on the API docs page. */
  readonly proof: string;
}

export const SIGNER_SOURCES: readonly SignerSource[] = [
  {
    contract: '0x6f859a4fc901873a85b8691d25a941a3fe605dbf',
    project: 'Veriga',
    event: 'ExecutedForwardRequest(address,uint256,bool)',
    topic0: '0x842fb24a83793558587a3dab2be7674da4a51d09c5542d6dd354e5d0ea70813c',
    people: [1],
    via: 'key',
    proof: 'OpenZeppelin ERC-2771 forwarder: it runs a request only with a valid signature from the address it is made for.',
  },
  {
    contract: '0x4e1a43b27f83532d1547c64b353cb23cdd7a490e',
    project: 'Veriga',
    event: 'PaymentRecorded(uint256,address,address,uint256,bytes32,uint64,uint8,uint8,uint256)',
    topic0: '0xe02b64adbb2d7c333d9a7d9d915b05a4a7117538fb06ea30fd991c286a09238a',
    people: [2, 3],
    // Method 2 (Cash) is only emitted after the contract has checked the customer's signature and the
    // shop's: its signature in recordConfirmedSale, its own call in recordAttestedSale. A payment in
    // QUSDC (0) or QIE (1) already counts for its sender, and its shop did nothing.
    onlyIf: { dataWord: 4, equals: 2 },
    via: 'key',
    proof: 'A cash sale is recorded only after the contract checks that the shop and the customer both approved it. Both count.',
  },
  {
    contract: '0xc081b272f4a84db7035f4d4e7d1c95da48a8451f',
    project: 'Tapname',
    event: 'UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)',
    topic0: '0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f',
    people: [2],
    via: 'smart_account',
    proof: 'ERC-4337 EntryPoint: an operation runs only after the account itself accepts its owner’s passkey signature.',
  },
  {
    contract: '0x2046359d5eb76db1588538d38a0f6451d2e16e37',
    project: 'Showmark',
    event: 'CheckedIn(uint256,address,uint8,address,uint64,uint32)',
    topic0: '0x9971bc03c36dc7d9093a9a9d0010335a713888c45979bb37679848cbc1306d38',
    people: [2],
    via: 'key',
    proof: 'A check-in needs the attendee’s signature and one from a door key the organizer authorized.',
  },
  {
    contract: '0x814b14bade84d283f6c22677ad424f581fb92940',
    project: 'Landfall',
    event: 'Settled(bytes32,uint8,address,uint256,uint256)',
    topic0: '0x2d4a6432196e2646694dc6f9fb74c9568708a9418f24c295488872b00f5a6016',
    people: [2],
    via: 'payee',
    proof: 'Each transfer is claimed with a new one-time key. The address that receives the money counts, not the key.',
  },
];

const BY_CONTRACT: ReadonlyMap<string, readonly SignerSource[]> = (() => {
  const m = new Map<string, SignerSource[]>();
  for (const s of SIGNER_SOURCES) m.set(s.contract, [...(m.get(s.contract) ?? []), s]);
  return m;
})();

/** The reviewed events of one contract; empty for every contract that isn't listed. */
export const signerSourcesFor = (contract: string): readonly SignerSource[] => BY_CONTRACT.get(contract.toLowerCase()) ?? [];

/**
 * Fingerprint of a contract's rules, null when it has none. The worker stores the one it last applied
 * (contracts.signer_rules), so a rule added or changed later re-reads that contract's whole history once.
 */
export const signerRulesKey = (contract: string): string | null => {
  const sources = signerSourcesFor(contract);
  if (sources.length === 0) return null;
  return sources
    .map((s) => `${s.topic0.slice(0, 10)}:${s.people.join('+')}:${s.onlyIf ? `${s.onlyIf.dataWord}=${s.onlyIf.equals}` : ''}:${s.via}`)
    .sort()
    .join('|');
};

const ADDRESS_TOPIC = /^0x0{24}[0-9a-f]{40}$/;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

/** The people named by one log of `source` (lowercase, each once), or [] if the log doesn't qualify. */
export const signersInLog = (source: SignerSource, log: { topics: readonly (string | null)[]; data: string }): string[] => {
  if (log.topics[0]?.toLowerCase() !== source.topic0) return [];
  if (source.onlyIf) {
    const at = 2 + source.onlyIf.dataWord * 64;
    const word = log.data.slice(at, at + 64);
    if (!/^[0-9a-f]{64}$/i.test(word) || BigInt(`0x${word}`) !== BigInt(source.onlyIf.equals)) return [];
  }
  const out = new Set<string>();
  for (const i of source.people) {
    const topic = log.topics[i]?.toLowerCase() ?? '';
    if (!ADDRESS_TOPIC.test(topic)) continue;
    const address = `0x${topic.slice(-40)}`;
    if (address !== ZERO_ADDRESS) out.add(address);
  }
  return [...out];
};
