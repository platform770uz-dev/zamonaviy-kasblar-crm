-- Operator profile, stage 1: every call an operator records in the profile is one row here («calls today», and later
-- the streak and the month funnel). The two functions that write a call get the result of the call as a parameter.
create table if not exists public.operator_calls (
  id bigint generated always as identity primary key,
  operator_id bigint not null,
  record_id uuid not null,
  claim_id bigint,
  at timestamptz not null default now(),
  result text not null,
  next_at timestamptz,
  meeting_at timestamptz,
  archived boolean not null default false
);
comment on table public.operator_calls is 'Operator profile: one row per call an operator recorded (result = no_answer | callback | thinking | booked | refused | wrong_number).';
create index if not exists operator_calls_operator_at on public.operator_calls (operator_id, at desc);
alter table public.operator_calls enable row level security;
revoke all on table public.operator_calls from anon, authenticated;

drop function if exists public.operator_save_call(uuid, uuid, bigint, jsonb, timestamptz, boolean, timestamptz);
drop function if exists public.operator_archive_lead(uuid, uuid, bigint, text, text, jsonb, text, timestamptz);

-- A recorded call of the lead's holder: the new values of the lead (the trigger lead_call_result_notify then tells
-- the owner and asks the AI for a tip, as after a call recorded in the CRM), the callback reminder, the counters.
-- p_seen = the lead's updated_at the caller computed the values from; a lead changed meanwhile is not overwritten.
create or replace function public.operator_save_call(p_record uuid, p_tab uuid, p_operator bigint, p_values jsonb, p_result text, p_next timestamptz, p_meeting timestamptz, p_seen timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_updated timestamptz;
  v_claim bigint;
begin
  select r.updated_at into v_updated from public.custom_records r where r.id = p_record and r.tab_id = p_tab for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  if p_values is null or jsonb_typeof(p_values) <> 'object' then return jsonb_build_object('ok', false, 'error', 'bad_values'); end if;
  select c.id into v_claim from public.operator_lead_claims c where c.record_id = p_record and c.operator_id = p_operator and c.released_at is null;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_yours'); end if;
  if p_seen is not null and v_updated is distinct from p_seen then return jsonb_build_object('ok', false, 'error', 'changed'); end if;
  update public.lead_callbacks set status = 'cancelled' where record_id = p_record and status = 'pending';
  if p_next is not null then
    insert into public.lead_callbacks (record_id, tab_id, due_at, lead_name, phone)
    values (p_record, p_tab, p_next, left(coalesce(p_values->>'Имя', ''), 120), left(coalesce(p_values->>'Телефон', ''), 60));
  end if;
  update public.custom_records set "values" = p_values, updated_at = now() where id = p_record;
  update public.operator_lead_claims
    set calls = calls + 1, first_call_at = coalesce(first_call_at, now()), last_call_at = now(),
        booked_at = case when p_result = 'booked' then coalesce(booked_at, now()) else booked_at end
  where id = v_claim;
  insert into public.operator_calls (operator_id, record_id, claim_id, result, next_at, meeting_at)
  values (p_operator, p_record, v_claim, left(coalesce(p_result, ''), 40), p_next, p_meeting);
  return jsonb_build_object('ok', true);
end $$;

-- A call that closes the lead (refusal, wrong number, no answer three times): the call is written and the lead goes
-- to the archive in one transaction, as archive_custom_record does for the CRM. The delete trigger closes the claim.
create or replace function public.operator_archive_lead(p_record uuid, p_tab uuid, p_operator bigint, p_reason text, p_note text, p_values jsonb, p_result text, p_by_name text, p_seen timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_updated timestamptz;
  v_claim bigint;
begin
  select r.updated_at into v_updated from public.custom_records r where r.id = p_record and r.tab_id = p_tab for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  select c.id into v_claim from public.operator_lead_claims c where c.record_id = p_record and c.operator_id = p_operator and c.released_at is null;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_yours'); end if;
  if p_seen is not null and v_updated is distinct from p_seen then return jsonb_build_object('ok', false, 'error', 'changed'); end if;
  if p_values is not null then
    if jsonb_typeof(p_values) <> 'object' then return jsonb_build_object('ok', false, 'error', 'bad_values'); end if;
    update public.custom_records set "values" = p_values, updated_at = now() where id = p_record;
  end if;
  update public.operator_lead_claims
    set calls = calls + 1, first_call_at = coalesce(first_call_at, now()), last_call_at = now()
  where id = v_claim;
  insert into public.operator_calls (operator_id, record_id, claim_id, result, archived)
  values (p_operator, p_record, v_claim, left(coalesce(p_result, ''), 40), true);
  perform set_config('crm.archive_reason', left(coalesce(p_reason, ''), 120), true);
  perform set_config('crm.archive_note', left(coalesce(p_note, ''), 600), true);
  delete from public.custom_records where id = p_record;
  perform set_config('crm.archive_reason', '', true);
  perform set_config('crm.archive_note', '', true);
  update public.deleted_custom_records set deleted_by_name = nullif(left(coalesce(p_by_name, ''), 120), '') where id = p_record;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.operator_save_call(uuid, uuid, bigint, jsonb, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.operator_archive_lead(uuid, uuid, bigint, text, text, jsonb, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.operator_save_call(uuid, uuid, bigint, jsonb, text, timestamptz, timestamptz, timestamptz) to service_role;
grant execute on function public.operator_archive_lead(uuid, uuid, bigint, text, text, jsonb, text, text, timestamptz) to service_role;
