-- Day 8 (22 Nov 2026): 90-day chain activity for the landing scene (§7.4 "The Record").
-- Owner decision 22 Nov: the worker counts known system txs (§4.5) per UTC day from the explorer
-- and the API serves GET /v1/chain/activity, so the terrain shows the real shape of activity with
-- the oracle bot subtracted, from one fast request.
create table chain_daily (
  day         date primary key,
  total_txs   int not null,            -- explorer /api/v2/stats/charts/transactions
  system_txs  int not null,            -- txs involving KNOWN_SYSTEM_ADDRESSES that UTC day
  updated_at  timestamptz not null default now()
);
alter table chain_daily enable row level security;
