-- Session 05 · Ex 03 "Route a decision and read it back": one row per agent decision on a close-approach record.
-- Written only by n8n (both Switch branches insert with the Supabase credential stored in n8n).
-- Read by the app's server route /api/agent-result (anon key, select-only). No sign-in in this single-user lab app,
-- so there is no owner column; in a multi-user app add owner uuid default auth.uid() and a policy "owner = auth.uid()".
-- All records are synthetic course data.

create extension if not exists pgcrypto;

create table if not exists agent_result (
  id uuid primary key default gen_random_uuid(),
  source_record_id text not null references fact_conjunction (conjunction_id),
  status text not null check (status in ('ready', 'needs_info')),
  rule_id text not null check (rule_id ~ '^R[0-9]+$'),
  reason text not null check (length(reason) between 1 and 1000),
  question text check (question is null or length(question) between 1 and 500),
  guide_version text,
  request_id text,
  created_at timestamptz not null default now(),
  -- ready = final record (no question); needs_info = draft that carries one follow-up question
  constraint agent_result_question_matches_status check (
    (status = 'ready' and question is null) or (status = 'needs_info' and question is not null)
  )
);
create index if not exists agent_result_created_idx on agent_result (created_at desc);
create index if not exists agent_result_record_idx on agent_result (source_record_id);

alter table agent_result enable row level security;
drop policy if exists "public read" on agent_result;
create policy "public read" on agent_result for select using (true);
grant select on agent_result to anon, authenticated;
revoke insert, update, delete on agent_result from anon, authenticated;
