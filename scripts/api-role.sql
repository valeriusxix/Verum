-- A database login for the public API that can only do what the API does: read the tables it serves,
-- and store ownership proofs. If the API were ever broken into, that login couldn't change a metric,
-- a Seal or a claim.
--
-- Run once in the Supabase SQL editor (after the worker has applied the migrations), with your own
-- random password of 20 or more letters and digits in the marked line. Then set API_DATABASE_URL to the same connection string
-- as DATABASE_URL, with user `verum_api.<project-ref>` and that password.
-- Safe to run again; do so when a new table is added to the list.

do $$
declare
  pw text := 'CHANGE_ME'; -- <- your password here
  t text;
begin
  if not exists (select from pg_roles where rolname = 'verum_api') then
    if length(pw) < 20 then
      raise exception 'Put your own password (20 or more characters) in the marked line first.';
    end if;
    execute format('create role verum_api login password %L', pw);
  end if;

  execute 'grant usage on schema public to verum_api';
  foreach t in array array[
    'projects', 'contracts', 'project_claims', 'team_wallets', 'ownership_proofs', 'sync_progress',
    'project_stats', 'daily_metrics', 'cohorts', 'wallet_flags', 'milestones', 'snapshots',
    'chain_pulse', 'chain_daily'
  ] loop
    execute format('grant select on public.%I to verum_api', t);
    -- Every table has row level security with no policies, so the role needs one per table.
    execute format('drop policy if exists verum_api_read on public.%I', t);
    execute format('create policy verum_api_read on public.%I for select to verum_api using (true)', t);
  end loop;

  -- The API's one write: POST /v1/ownership-proofs.
  grant insert, update on public.ownership_proofs to verum_api;
  drop policy if exists verum_api_insert on public.ownership_proofs;
  create policy verum_api_insert on public.ownership_proofs for insert to verum_api with check (true);
  drop policy if exists verum_api_update on public.ownership_proofs;
  create policy verum_api_update on public.ownership_proofs for update to verum_api using (true) with check (true);
end
$$;
