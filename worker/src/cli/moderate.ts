/**
 * Hide or restore a page, e.g. one impersonating another project. The registry can't revoke a
 * registration, so this only affects Verum: a hidden page isn't listed, returns 404 (its badge says
 * "not found"), gets no Seals and isn't indexed any further. Nothing is deleted.
 *
 *   pnpm --filter @verum/worker moderate list
 *   pnpm --filter @verum/worker moderate hide <slug> --reason "impersonates X"
 *   pnpm --filter @verum/worker moderate show <slug>
 */
import { slugSchema } from '@verum/shared';
import { parseArgs } from 'node:util';
import { createDb } from '../db';
import { loadEnv } from '../env';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { reason: { type: 'string' } } });
const [action, slugArg] = positionals;

const env = loadEnv();
const sql = createDb(env.DATABASE_URL, env.DATABASE_CA_CERT);
try {
  if (action === 'list') {
    const rows = await sql`select slug, name, owner_address, hidden_at, hidden_reason from projects where hidden_at is not null order by hidden_at desc`;
    console.log(rows.length ? rows.map((r) => `${r.slug}  ${r.name}  ${r.owner_address ?? '-'}  ${r.hidden_reason ?? ''}`).join('\n') : 'no hidden pages');
  } else if (action === 'hide' || action === 'show') {
    const slug = slugSchema.parse(slugArg);
    if (action === 'hide' && !values.reason?.trim()) throw new Error('say why: --reason "…"');
    const r = await sql`
      update projects set hidden_at = ${action === 'hide' ? new Date() : null}, hidden_reason = ${action === 'hide' ? values.reason!.trim() : null}
      where slug = ${slug}`;
    if (!r.count) throw new Error(`no project "${slug}"`);
    console.log(`${slug} is now ${action === 'hide' ? 'hidden' : 'visible'} (the API's cache follows within 10 minutes)`);
  } else {
    throw new Error('usage: moderate list | hide <slug> --reason "…" | show <slug>');
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
