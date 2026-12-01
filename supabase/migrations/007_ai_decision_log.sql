-- Session 04 · Ex 03 "AI proposes, you approve": audit log of every decision on an AI proposal.
-- Readable by the app (evidence). Written only through log_ai_decision(), which the Vercel server calls with the
-- lab key; the database checks it against a stored hash, so the browser (and anyone without the key) cannot write.

create table if not exists ai_decision_log (
  decision_id bigserial primary key,
  proposal_id uuid not null unique,
  decision text not null check (decision in ('approved', 'rejected')),
  decided_by text not null check (length(decided_by) between 2 and 80),
  decided_at timestamptz not null default now(),
  action text not null check (action in ('email', 'trello', 'github')),
  rule text not null,
  draft_title text not null,
  result_status text,
  result_ref text,
  model text
);
alter table ai_decision_log enable row level security;
drop policy if exists "public read" on ai_decision_log;
create policy "public read" on ai_decision_log for select using (true);
grant select on ai_decision_log to anon, authenticated;
revoke insert, update, delete on ai_decision_log from anon, authenticated;

-- Hash of LAB_ACCESS_KEY (never the key itself). No policies: nobody can read it through the API.
create table if not exists lab_secret (id int primary key default 1 check (id = 1), key_sha256 text not null);
alter table lab_secret enable row level security;
revoke all on lab_secret from anon, authenticated;

create or replace function log_ai_decision(
  p_key text, p_proposal_id uuid, p_decision text, p_decided_by text, p_action text, p_rule text,
  p_draft_title text, p_result_status text, p_result_ref text, p_model text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r ai_decision_log;
begin
  if p_key is null or encode(sha256(convert_to(p_key, 'UTF8')), 'hex') is distinct from (select key_sha256 from lab_secret where id = 1) then
    return jsonb_build_object('status', 'rejected', 'message', 'Lab key not accepted.');
  end if;
  insert into ai_decision_log (proposal_id, decision, decided_by, action, rule, draft_title, result_status, result_ref, model)
  values (p_proposal_id, p_decision, trim(p_decided_by), p_action, left(p_rule, 500), left(p_draft_title, 200), left(p_result_status, 40), left(p_result_ref, 300), left(p_model, 80))
  on conflict (proposal_id) do nothing
  returning * into r;
  if r.decision_id is null then return jsonb_build_object('status', 'duplicate', 'message', 'This proposal was already decided.'); end if;
  return jsonb_build_object('status', 'logged', 'entry', to_jsonb(r));
end $$;
revoke all on function log_ai_decision(text, uuid, text, text, text, text, text, text, text, text) from public;
grant execute on function log_ai_decision(text, uuid, text, text, text, text, text, text, text, text) to anon, authenticated;

-- Then, once, in the SQL Editor (replace the text between the quotes with your LAB_ACCESS_KEY value):
-- insert into lab_secret (id, key_sha256) values (1, encode(sha256(convert_to('PASTE_YOUR_LAB_ACCESS_KEY', 'UTF8')), 'hex'))
--   on conflict (id) do update set key_sha256 = excluded.key_sha256;
