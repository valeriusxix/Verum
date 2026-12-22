import { readFileSync } from 'node:fs';
import postgres from 'postgres';

export type Sql = postgres.Sql;
/** Anything that can run queries: the pool or a transaction handle from `sql.begin`. */
export type Db = postgres.ISql;

/**
 * True when a query failed because the database is away or busy (connection lost, deadlock, out of
 * connections, shutting down), so the same work can succeed later. False for an error caused by the
 * data itself, which would fail again on every retry.
 */
export const isDbUnavailable = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== 'string') return false;
  return (
    /^(08|40|53|57|58)[0-9A-Z]{3}$/.test(code) || // SQLSTATE classes
    /^CONNECT(ION)?_/.test(code) || // postgres.js
    /^E(?!RR_)[A-Z_]+$/.test(code) || // node sockets: ECONNRESET, EAI_AGAIN, …
    /^ERR_(TLS|SSL)_/.test(code)
  );
};

/**
 * TLS options. `ca` is Supabase's CA certificate, as a file path or as the PEM text itself (easier on
 * a host like Railway, where an env variable is simpler than a file). With it, the server's
 * certificate and hostname are verified; without it, traffic is encrypted but a server in the middle
 * could pose as the database.
 */
export const dbTls = (ca?: string) =>
  ca ? { ca: ca.includes('-----BEGIN CERTIFICATE-----') ? ca.replaceAll('\\n', '\n') : readFileSync(ca, 'utf8'), rejectUnauthorized: true } : ('require' as const);

/** True when certificate checks are off for a database that isn't on this machine. */
export const unverifiedDb = (url: string, ca?: string): boolean =>
  !ca && !/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);

/**
 * Supabase: use the **Session pooler** string (port 5432, IPv4). The Transaction pooler (6543)
 * can't hold prepared statements, so prepare is switched off if that port is used.
 *
 * TLS: postgres.js v4 defaults to `ssl: false` (unencrypted), so TLS is always required here.
 * Supabase's pooler certificate chains to Supabase's own CA (checked 20 Nov 2026), not a public
 * one, so system CAs can't verify it: see `dbTls` (the CA is at Dashboard → Database Settings → SSL
 * Configuration).
 */
export const createDb = (url: string, ca?: string): Sql =>
  postgres(url, {
    max: 5,
    prepare: !/:6543(\/|$)/.test(url),
    ssl: dbTls(ca),
    idle_timeout: 30,
    onnotice: () => {},
    connection: { application_name: 'verum-worker' },
  });
