-- 25 Dec 2026: people who act without sending the tx (packages/shared/signers.ts). One row per person
-- named by a reviewed event: the signer of a relayed request, the account behind an ERC-4337
-- operation, or who a one-time key paid. Kept apart from `txs`, whose rows stay exactly what the
-- explorer returned. (011 is taken by the 22 Dec security review branch; the two don't depend on each other.)
create table if not exists tx_signers (
  contract  text not null references contracts (address) on delete cascade,
  hash      text not null,
  log_index int not null,
  pos       smallint not null,              -- a sale names two people in one log
  block     bigint not null,
  signer    text not null check (signer ~ '^0x[0-9a-f]{40}$'),
  via       text not null check (via in ('key', 'smart_account', 'payee')),
  primary key (contract, hash, log_index, pos)
);
create index if not exists tx_signers_block on tx_signers (contract, block);
alter table tx_signers enable row level security;

-- The rules last applied to a contract (signerRulesKey). Different from the code's = its events are
-- read again from the first block, so already-synced contracts are corrected once after this deploy.
alter table contracts add column if not exists signer_rules text;

-- Of organic_mau: accounts that never sent a tx to the project themselves in those 30 days.
alter table project_stats add column if not exists gas_free_mau int not null default 0;
