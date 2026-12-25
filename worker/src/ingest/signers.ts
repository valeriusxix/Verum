/**
 * Reads the people behind relayed txs from the reviewed events in packages/shared/signers.ts.
 *
 *  - Only contracts on that list cost a request; for every other contract this returns nothing.
 *  - Same source and re-org rule as the other streams: the explorer up to its indexed head, with the
 *    last blocks re-read each sync (sync.ts replaces both tables in one transaction).
 */
import { LOGS_PAGE_SIZE, signerSourcesFor, signersInLog, type ExplorerLogRow, type SignerSource, type SignerVia } from '@verum/shared';
import type { Db } from '../db';
import type { ExplorerApi } from '../explorer/api';
import type { Priority } from '../explorer/throttle';
import type { Logger } from '../log';
import { paginateByBlock } from './paginate';

export interface TxSigner {
  contract: string;
  hash: string;
  log_index: number;
  /** Order within the log (a sale names the shop, then the customer). */
  pos: number;
  block: number;
  signer: string;
  via: SignerVia;
}

const SIGNER_COLUMNS = ['contract', 'hash', 'log_index', 'pos', 'block', 'signer', 'via'] as const satisfies readonly (keyof TxSigner)[];
const INSERT_CHUNK = 1000;

/** One explorer log -> its people. Pure. */
export const normalizeSigners = (source: SignerSource, r: ExplorerLogRow): TxSigner[] =>
  signersInLog(source, r).map((signer, pos) => ({
    contract: source.contract,
    hash: r.transactionHash.toLowerCase(),
    log_index: r.logIndex,
    pos,
    block: r.blockNumber,
    signer,
    via: source.via,
  }));

/** Everyone named by the contract's reviewed events in [from, to]. */
export const fetchSigners = async (
  api: Pick<ExplorerApi, 'logs'>,
  address: string,
  from: number,
  to: number,
  priority: Priority,
  log: Logger,
): Promise<TxSigner[]> => {
  const out = new Map<string, TxSigner>();
  for (const source of signerSourcesFor(address)) {
    for await (const rows of paginateByBlock({
      startblock: from,
      maxPageSize: LOGS_PAGE_SIZE,
      minPageSize: LOGS_PAGE_SIZE, // getLogs has no page-size parameter
      fetchPage: (startblock) => api.logs(address, source.topic0, { startblock, endblock: to }, { priority }),
      blockOf: (r) => r.blockNumber,
      log,
    })) {
      for (const r of rows) for (const s of normalizeSigners(source, r)) out.set(`${s.hash}|${s.log_index}|${s.pos}`, s);
    }
  }
  return [...out.values()];
};

/** Replaces the contract's stored people from block `from` on. Run inside the caller's transaction. */
export const replaceSigners = async (tx: Db, address: string, from: number, rows: readonly TxSigner[]): Promise<void> => {
  await tx`delete from tx_signers where contract = ${address} and block >= ${from}`;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    await tx`insert into tx_signers ${tx(rows.slice(i, i + INSERT_CHUNK) as TxSigner[], ...SIGNER_COLUMNS)} on conflict do nothing`;
  }
};
