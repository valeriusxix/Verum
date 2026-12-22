/**
 * Database-backed tests run against a real Postgres when TEST_DATABASE_URL is set (CI sets it) and
 * are skipped otherwise. Each test gets its own scratch database, dropped afterwards; the database
 * named in the URL is only connected to, never changed.
 *
 *   TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm --filter @verum/worker test
 */
import { test } from 'node:test';
import postgres from 'postgres';
import type { Sql } from '../src/db';
import { migrate } from '../src/db/migrate';
import { setLogLevel } from '../src/log';

const url = process.env.TEST_DATABASE_URL;
let n = 0;

export const dbTest = (name: string, fn: (sql: Sql) => Promise<void>): void => {
  test(name, { skip: url ? false : 'TEST_DATABASE_URL is not set' }, async () => {
    setLogLevel('error');
    const db = `verum_test_${process.pid}_${++n}`;
    const admin = postgres(url!, { max: 1, onnotice() {} });
    try {
      await admin.unsafe(`create database ${db}`);
      const target = new URL(url!);
      target.pathname = `/${db}`;
      const sql = postgres(target.href, { max: 4, onnotice() {} }) as unknown as Sql;
      try {
        await migrate(sql);
        await fn(sql);
      } finally {
        await sql.end({ timeout: 5 });
      }
    } finally {
      await admin.unsafe(`drop database if exists ${db} with (force)`);
      await admin.end({ timeout: 5 });
    }
  });
};
