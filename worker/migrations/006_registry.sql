-- Day 7 (21 Nov 2026): registry listener, claims and ownership proofs.
-- Owner decisions, 21 Nov:
--   * Until the Day 9 mainnet deploy, registrations run on the TESTNET registry while Verum indexes
--     mainnet contracts (REGISTRY_NETWORK). `projects.registry_network` records which registry a
--     claim lives on; a claim on another network doesn't count as claimed.
--   * Conflicts: unclaimed (pre-indexed) pages always yield a slug/contract to a registrant. Between
--     claimed projects a contract moves only to an owner who created it or proved it with a creator
--     signature (ownership_proofs). Otherwise the registrant's claim stays pending, "held by" the holder.
--   * Milestone targets on-chain: counts as integers, USD whole dollars, D7 in basis points.
--     `milestones.target` stores the DISPLAY value (D7 as a ratio), like project_stats.

alter table projects add column registry_network text check (registry_network in ('mainnet', 'testnet'));
alter table projects add column metadata_uri text;
-- onchain ids are per registry: unique per (network, id), not globally
alter table projects drop constraint if exists projects_onchain_project_id_key;
create unique index projects_registry_id on projects (registry_network, onchain_project_id)
  where onchain_project_id is not null;

-- Listener cursor, one row per registry.
create table registry_cursor (
  network    text not null,
  registry   text not null,
  last_block bigint not null,
  updated_at timestamptz not null default now(),
  primary key (network, registry)
);

-- Every contract a project listed on-chain (ContractsAdded). `contracts.project_id` says who holds it.
create table project_claims (
  project_id  int not null references projects on delete cascade,
  contract    text not null check (contract ~ '^0x[0-9a-f]{40}$'),
  block       bigint not null,
  tx_hash     text not null,
  primary key (project_id, contract)
);
create index on project_claims (contract);

-- Self-declared team wallets from metadataURI (flagged `team`, §5.3).
create table team_wallets (
  project_id int not null references projects on delete cascade,
  address    text not null check (address ~ '^0x[0-9a-f]{40}$'),
  primary key (project_id, address)
);

-- EIP-191 creator signatures (§6). Valid while `owner` is still the project's owner.
create table ownership_proofs (
  project_id int not null references projects on delete cascade,
  contract   text not null,
  creator    text not null,
  owner      text not null,
  message    text not null,
  signature  text not null,
  created_at timestamptz not null default now(),
  primary key (project_id, contract)
);

-- On-chain watchlist (Watched events): latest state per (project, wallet).
create table watches (
  project_id int not null references projects on delete cascade,
  address    text not null,
  watching   bool not null,
  block      bigint not null,
  tx_hash    text not null,
  primary key (project_id, address)
);

-- Rollup input fingerprint: owner, team wallets and contract set. A change re-runs the rollup even
-- when no new blocks were synced (a new team wallet changes the flags).
alter table project_stats add column inputs_key text;

alter table registry_cursor  enable row level security;
alter table project_claims   enable row level security;
alter table team_wallets     enable row level security;
alter table ownership_proofs enable row level security;
alter table watches          enable row level security;
