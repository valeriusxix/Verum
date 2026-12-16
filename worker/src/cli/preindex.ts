/**
 * Pre-index every verified QIE mainnet contract as unclaimed pages (§9.1; one page per creator,
 * owner decision 27 Nov 2026). The worker daemon also runs this on a timer (PREINDEX_INTERVAL_MS);
 * this command is for a manual run or a dry run.
 *
 *   pnpm --filter @verum/worker preindex [--dry-run]
 */
import { parseArgs } from 'node:util';
import { createContext } from '../context';
import { logger } from '../log';
import { preindexVerified } from '../preindex-job';

const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' } } });

const main = async () => {
  const { sql, api } = createContext();
  try {
    const dryRun = Boolean(values['dry-run']);
    const r = await preindexVerified({ sql, api, log: logger('preindex') }, { dryRun });
    console.log(
      dryRun
        ? `dry run: ${r.fresh} new contracts found`
        : `done: ${r.pages} new pages, ${r.added} contracts queued for backfill`,
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
};

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
