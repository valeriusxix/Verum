/**
 * The API's queries against a real Postgres, as the restricted role from scripts/api-role.sql
 * (22 Dec 2026 review). Runs when TEST_DATABASE_URL is set; uses its own scratch database and role.
 */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import postgres from 'postgres';
import { createPgRepo } from '../src/repo';
import type { Sql } from '../src/db';

const url = process.env.TEST_DATABASE_URL;
const root = new URL('../../', import.meta.url);
const OWNER = `0x${'a1'.repeat(20)}`;
const CONTRACT = `0x${'c1'.repeat(20)}`;
const PASSWORD = 'only-for-this-scratch-database';

test('repo: works as the restricted role, which can write only ownership proofs; hidden pages are gone', { skip: url ? false : 'TEST_DATABASE_URL is not set' }, async () => {
  const name = `verum_test_api_${process.pid}`;
  const admin = postgres(url!, { max: 1, onnotice() {} });
  const at = (user?: string) => {
    const u = new URL(url!);
    u.pathname = `/${name}`;
    if (user) {
      u.username = user;
      u.password = PASSWORD;
    }
    return postgres(u.href, { max: 3, onnotice() {} }) as unknown as Sql;
  };
  await admin.unsafe(`create database ${name}`);
  const owner = at();
  let api: Sql | undefined;
  try {
    const dir = new URL('worker/migrations/', root);
    await owner`create table schema_migrations (name text primary key, applied_at timestamptz not null default now())`; // as migrate.ts does
    for (const f of (await readdir(dir)).filter((x) => x.endsWith('.sql')).sort()) await owner.unsafe(await readFile(new URL(f, dir), 'utf8'));
    const template = (await readFile(new URL('scripts/api-role.sql', root), 'utf8')).replaceAll('verum_api', name);
    await assert.rejects(owner.unsafe(template), /Put your own password/, 'the placeholder password is refused');
    const roleSql = template.replace('CHANGE_ME', PASSWORD);
    await owner.unsafe(roleSql);
    await owner.unsafe(roleSql); // safe to run again

    for (const [id, slug] of [[1, 'shown'], [2, 'impostor']] as const) {
      await owner`insert into projects (id, slug, name, owner_address, onchain_project_id, registry_network, claimed)
                  values (${id}, ${slug}, ${slug}, ${OWNER}, ${id}, 'mainnet', true)`;
    }
    await owner`insert into contracts (address, project_id, creator_address) values (${CONTRACT}, 1, ${OWNER})`;
    for (const n of [1, 2, 3]) await owner`insert into wallet_flags (project_id, address, flag, reason) values (1, ${`0x${String(n).repeat(40)}`}, 'bot', 'test')`;
    await owner`update projects set hidden_at = now(), hidden_reason = 'test' where slug = 'impostor'`;

    api = at(name);
    const repo = createPgRepo(api, 'mainnet');
    assert.deepEqual((await repo.listProjects({ sort: 'organic_wau', limit: 10, offset: 0 })).items.map((p) => p.slug), ['shown']);
    assert.equal(await repo.getProject('impostor'), null);
    assert.equal(await repo.projectId('impostor'), null);
    assert.equal(await repo.badgeStats('impostor'), undefined);
    assert.equal((await repo.getProject('shown'))!.project.contracts[0]!.ownership, 'owner_verified');
    assert.deepEqual(await repo.contractProject(CONTRACT), { slug: 'shown', name: 'shown' });
    const page = await repo.flags(1, { flag: 'bot', limit: 2, offset: 0 });
    assert.equal(page.items.length, 2);
    assert.equal(page.hasMore, true);

    // Every other read the API makes, for its permissions.
    await repo.metrics(1, 'all', '2026-12-22');
    await repo.cohorts(1);
    await repo.milestones(1, '2026-12-22');
    await repo.snapshots(1);
    await repo.snapshot(1, '2026-12-21');
    await repo.sync(1);
    await repo.pulse();
    await repo.latestSeals(5);
    await repo.activity();
    await repo.proofTarget('shown', CONTRACT);
    const proof = { projectId: 1, contract: CONTRACT, owner: OWNER, creator: OWNER, message: 'm', signature: '0x' };
    await repo.saveProof(proof);
    await repo.saveProof(proof); // the upsert path

    for (const write of [
      api`update projects set owner_address = null`,
      api`delete from contracts`,
      api`insert into team_wallets (project_id, address) values (1, ${OWNER})`,
      api`delete from ownership_proofs`,
      api`select * from attester_txs`,
      api`create table t (a int)`,
    ]) {
      await assert.rejects(write, /permission denied/);
    }
  } finally {
    await api?.end({ timeout: 5 });
    await owner.end({ timeout: 5 });
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.unsafe(`drop role if exists ${name}`);
    await admin.end({ timeout: 5 });
  }
});
