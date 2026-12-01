-- Session 04 · Ex 03 fix: record the approval BEFORE the action runs, then store the action's result.
-- ai-decision.js now calls log_ai_decision(..., result 'running') first; if that fails, nothing runs.
-- finish_ai_decision() then fills in the result on that same record (only while it is still 'running').

create or replace function finish_ai_decision(p_key text, p_proposal_id uuid, p_result_status text, p_result_ref text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r ai_decision_log;
begin
  if p_key is null or encode(sha256(convert_to(p_key, 'UTF8')), 'hex') is distinct from (select key_sha256 from lab_secret where id = 1) then
    return jsonb_build_object('status', 'rejected', 'message', 'Lab key not accepted.');
  end if;
  update ai_decision_log set result_status = left(p_result_status, 40), result_ref = left(p_result_ref, 300)
   where proposal_id = p_proposal_id and decision = 'approved' and result_status = 'running'
  returning * into r;
  if r.decision_id is null then return jsonb_build_object('status', 'not_found', 'message', 'No running approval for this proposal.'); end if;
  return jsonb_build_object('status', 'logged', 'entry', to_jsonb(r));
end $$;
revoke all on function finish_ai_decision(text, uuid, text, text) from public;
grant execute on function finish_ai_decision(text, uuid, text, text) to anon, authenticated;

-- If the decision log says "Lab key not accepted": the stored hash must be of your real LAB_ACCESS_KEY
-- (the same value as in Vercel, no spaces). Run once, with your key between the quotes:
-- insert into lab_secret (id, key_sha256) values (1, encode(sha256(convert_to('PASTE_YOUR_LAB_ACCESS_KEY', 'UTF8')), 'hex'))
--   on conflict (id) do update set key_sha256 = excluded.key_sha256;
