-- 16 Dec 2026 review: remember a Seal tx that was broadcast but not yet confirmed. While it is set,
-- the attester neither rewrites the payload nor sends a second Seal for the same day, so the stored
-- payload always matches the hash that goes on-chain.
alter table snapshots add column if not exists sent_tx text;
