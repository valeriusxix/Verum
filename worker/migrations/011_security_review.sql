-- 22 Dec 2026 security review.

-- The name a project registered on-chain. Usually equal to `slug`. It differs when the name belongs
-- to a pre-indexed page the registrant has no claim to: the page keeps its URL and the registrant's
-- project gets `<name>-<on-chain id>` until it qualifies (listener.ts, reconcileSlugs).
alter table projects add column if not exists onchain_slug text;
update projects set onchain_slug = slug where claimed and onchain_project_id is not null and onchain_slug is null;

-- Operator moderation (cli/moderate.ts). The registry can't revoke a registration, so an abusive
-- page is hidden here: the API and the attester skip it.
alter table projects add column if not exists hidden_at timestamptz;
alter table projects add column if not exists hidden_reason text;

-- Registry events that could not be stored. One bad event is recorded here and skipped, so it can't
-- hold up every registration after it. To replay after a fix: set registry_cursor.last_block below
-- the lowest block listed (handlers are idempotent); a replayed event that succeeds is removed.
create table if not exists registry_failed_events (
  network    text not null,
  registry   text not null,
  block      bigint not null,
  log_index  int not null,
  tx_hash    text not null,
  kind       text not null,
  onchain_id bigint not null,
  error      text not null,
  attempts   int not null default 1,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  primary key (network, registry, block, log_index)
);
alter table registry_failed_events enable row level security;

-- Back-off for listed addresses that aren't contracts (or the explorer can't answer for), so they
-- don't take an explorer request on every 30 s pass.
alter table project_claims add column if not exists check_attempts int not null default 0;
alter table project_claims add column if not exists next_check_at timestamptz;

-- Milestone windows outside 1–3650 days are ignored by the listener; keep the table to the same rule.
-- (These rows mirror the chain, so removing one loses nothing.)
delete from milestones where window_days not between 1 and 3650;
alter table milestones add constraint milestones_window_days_range check (window_days between 1 and 3650);

-- Every tx the attester sends. Its limits (daily budget, marks per project, pause after a revert)
-- are counted from here, so they hold across restarts.
create table if not exists attester_txs (
  tx_hash    text primary key,
  project_id int references projects on delete set null,
  kind       text not null check (kind in ('snapshot', 'markMilestone')),
  idx        smallint,
  status     text not null default 'sent' check (status in ('sent', 'success', 'reverted', 'dropped')),
  sent_at    timestamptz not null default now()
);
create index if not exists attester_txs_recent on attester_txs (sent_at);
alter table attester_txs enable row level security;
