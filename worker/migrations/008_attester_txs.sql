-- §9 integrity (owner decision 29 Nov): the attester's own txs to the registry (Seals, milestone
-- marks, including reverted ones) are not counted as activity on Verum's own page. They are kept
-- out of every metric and shown separately as this all-time count.
alter table project_stats add column if not exists attester_txs integer not null default 0;
