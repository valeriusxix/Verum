-- 16 Dec 2026 (owner decisions):
--  * claim rule: a contract moves into a project only if its owner deployed it, is its on-chain
--    owner() (the deployer handed it over) or holds a creator proof. owner() is cached here.
--  * milestone clock: starts when the project registered / claimed on-chain (never before the
--    winners' date), so late registrants get their full window.
alter table contracts add column if not exists onchain_owner text;
alter table contracts add column if not exists onchain_owner_checked_at timestamptz;
alter table projects add column if not exists registered_at timestamptz;
