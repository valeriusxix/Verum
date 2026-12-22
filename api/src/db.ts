import { readFileSync } from 'node:fs';
import postgres from 'postgres';

export type Sql = postgres.Sql;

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
 * Same rules as the worker (§12): TLS always required (postgres.js defaults to unencrypted);
 * Supabase Session pooler; optional CA for full certificate verification. Read-only use.
 */
export const createDb = (url: string, ca?: string): Sql =>
  postgres(url, {
    max: 5,
    prepare: !/:6543(\/|$)/.test(url),
    ssl: dbTls(ca),
    idle_timeout: 30,
    onnotice: () => {},
    connection: { application_name: 'verum-api' },
  });
