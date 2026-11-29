-- Operator profile, stage 1 (owner's survey of 2026-11-29). The call-centre operators work in a Mini App of
-- @eduteachuz_bot (function operator-api): a lead belongs to the operator who took it from the shared queue, he
-- records the calls, and a lead he does not call in time goes back to the queue. Until now every lead and call in the
-- CRM carried one name, so a deal could not be credited to anyone.
-- Only the service role works with these tables and functions (Row Level Security without policies).

-- Who holds a lead, and the history of it: one open row per lead (released_at is null), closed rows stay for the
-- 30-day rule after an archive, the month funnel and the commissions of stage 2.
create table if not exists public.operator_lead_claims (
  id bigint generated always as identity primary key,
  record_id uuid not null,
  tab_id uuid not null,
  operator_id bigint not null,
  operator_name text,
  lead_name text,
  phone_key text,
  taken_at timestamptz not null default now(),
  taken_via text not null default 'list' check (taken_via in ('list', 'message', 'owner')),
  first_call_at timestamptz,
  last_call_at timestamptz,
  calls integer not null default 0,
  booked_at timestamptz,
  released_at timestamptz,
  release_reason text check (release_reason in ('overdue', 'archived', 'student', 'owner')),
  release_note text
);
comment on table public.operator_lead_claims is 'Operator profile: which operator (Telegram id) holds which lead of the CRM. One open row per lead; closed rows are the history.';
comment on column public.operator_lead_claims.phone_key is 'Last 9 digits of the lead''s phone: a payment in the Super Intellekt Kids bot is matched to the operator by it (stage 2).';
comment on column public.operator_lead_claims.release_reason is 'overdue = not called within 24 hours after the due time; archived = the lead left the list; student = became a student in the CRM; owner = reassigned by the owner.';
create unique index if not exists operator_lead_claims_open on public.operator_lead_claims (record_id) where released_at is null;
create index if not exists operator_lead_claims_operator on public.operator_lead_claims (operator_id) where released_at is null;
create index if not exists operator_lead_claims_phone on public.operator_lead_claims (phone_key);
alter table public.operator_lead_claims enable row level security;
revoke all on table public.operator_lead_claims from anon, authenticated;

-- Switches of the profile. profile.live = false: the operators still get the old messages and the script button;
-- true: the profile is their workplace (see operator-notify and eduteach-bot).
create table if not exists public.operator_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
comment on table public.operator_settings is 'Operator profile switches: profile = {"live": true|false}; daily = the day the morning summary was last sent.';
alter table public.operator_settings enable row level security;
revoke all on table public.operator_settings from anon, authenticated;
insert into public.operator_settings (key, value) values ('profile', '{"live": false}'::jsonb) on conflict (key) do nothing;

-- Takes a free lead for an operator. A lead has one holder; an operator may hold at most p_limit leads he has not
-- called yet (the owner's rule: 10).
create or replace function public.operator_take_lead(p_record uuid, p_tab uuid, p_operator bigint, p_name text, p_via text, p_limit integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_values jsonb;
  v_holder bigint;
  v_open integer;
begin
  perform pg_advisory_xact_lock(7426001, (p_operator % 2147483647)::integer);
  select r."values" into v_values from public.custom_records r where r.id = p_record and r.tab_id = p_tab for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  if coalesce(v_values->>'Статус консультации', '') = 'student' or exists (select 1 from public.lead_students s where s.record_id = p_record) then
    return jsonb_build_object('ok', false, 'error', 'student');
  end if;
  select c.operator_id into v_holder from public.operator_lead_claims c where c.record_id = p_record and c.released_at is null;
  if found then
    if v_holder = p_operator then return jsonb_build_object('ok', true, 'already', true); end if;
    return jsonb_build_object('ok', false, 'error', 'taken');
  end if;
  select count(*) into v_open from public.operator_lead_claims c where c.operator_id = p_operator and c.released_at is null and c.calls = 0;
  if v_open >= p_limit then return jsonb_build_object('ok', false, 'error', 'limit', 'open', v_open); end if;
  insert into public.operator_lead_claims (record_id, tab_id, operator_id, operator_name, lead_name, phone_key, taken_via)
  values (
    p_record, p_tab, p_operator, nullif(left(coalesce(p_name, ''), 120), ''), nullif(left(coalesce(v_values->>'Имя', ''), 160), ''),
    nullif(right(regexp_replace(coalesce(v_values->>'Телефон', ''), '\D', '', 'g'), 9), ''),
    case when p_via in ('list', 'message', 'owner') then p_via else 'list' end
  );
  return jsonb_build_object('ok', true);
end $$;

-- A recorded call of the lead's holder: the new values of the lead (the trigger lead_call_result_notify then tells
-- the owner and asks the AI for a tip, as after a call recorded in the CRM), the callback reminder, the counters.
-- p_seen = the lead's updated_at the caller computed the values from; a lead changed meanwhile is not overwritten.
create or replace function public.operator_save_call(p_record uuid, p_tab uuid, p_operator bigint, p_values jsonb, p_next timestamptz, p_booked boolean, p_seen timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_updated timestamptz;
begin
  select r.updated_at into v_updated from public.custom_records r where r.id = p_record and r.tab_id = p_tab for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  if p_values is null or jsonb_typeof(p_values) <> 'object' then return jsonb_build_object('ok', false, 'error', 'bad_values'); end if;
  if not exists (select 1 from public.operator_lead_claims c where c.record_id = p_record and c.operator_id = p_operator and c.released_at is null) then
    return jsonb_build_object('ok', false, 'error', 'not_yours');
  end if;
  if p_seen is not null and v_updated is distinct from p_seen then return jsonb_build_object('ok', false, 'error', 'changed'); end if;
  update public.lead_callbacks set status = 'cancelled' where record_id = p_record and status = 'pending';
  if p_next is not null then
    insert into public.lead_callbacks (record_id, tab_id, due_at, lead_name, phone)
    values (p_record, p_tab, p_next, left(coalesce(p_values->>'Имя', ''), 120), left(coalesce(p_values->>'Телефон', ''), 60));
  end if;
  update public.custom_records set "values" = p_values, updated_at = now() where id = p_record;
  update public.operator_lead_claims
    set calls = calls + 1, first_call_at = coalesce(first_call_at, now()), last_call_at = now(),
        booked_at = case when p_booked then coalesce(booked_at, now()) else booked_at end
  where record_id = p_record and released_at is null;
  return jsonb_build_object('ok', true);
end $$;

-- A call that closes the lead (refusal, wrong number, no answer three times): the call is written and the lead goes
-- to the archive in one transaction, as archive_custom_record does for the CRM. The trigger below closes the claim.
create or replace function public.operator_archive_lead(p_record uuid, p_tab uuid, p_operator bigint, p_reason text, p_note text, p_values jsonb, p_by_name text, p_seen timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_updated timestamptz;
begin
  select r.updated_at into v_updated from public.custom_records r where r.id = p_record and r.tab_id = p_tab for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'gone'); end if;
  if not exists (select 1 from public.operator_lead_claims c where c.record_id = p_record and c.operator_id = p_operator and c.released_at is null) then
    return jsonb_build_object('ok', false, 'error', 'not_yours');
  end if;
  if p_seen is not null and v_updated is distinct from p_seen then return jsonb_build_object('ok', false, 'error', 'changed'); end if;
  if p_values is not null then
    if jsonb_typeof(p_values) <> 'object' then return jsonb_build_object('ok', false, 'error', 'bad_values'); end if;
    update public.custom_records set "values" = p_values, updated_at = now() where id = p_record;
  end if;
  update public.operator_lead_claims
    set calls = calls + 1, first_call_at = coalesce(first_call_at, now()), last_call_at = now()
  where record_id = p_record and released_at is null;
  perform set_config('crm.archive_reason', left(coalesce(p_reason, ''), 120), true);
  perform set_config('crm.archive_note', left(coalesce(p_note, ''), 600), true);
  delete from public.custom_records where id = p_record;
  perform set_config('crm.archive_reason', '', true);
  perform set_config('crm.archive_note', '', true);
  update public.deleted_custom_records set deleted_by_name = nullif(left(coalesce(p_by_name, ''), 120), '') where id = p_record;
  return jsonb_build_object('ok', true);
end $$;

-- A lead that leaves the list (archived from the profile or the CRM, or deleted) is nobody's any more.
create or replace function public.operator_claim_release_on_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.operator_lead_claims
    set released_at = now(), release_reason = 'archived',
        release_note = nullif(left(coalesce(current_setting('crm.archive_reason', true), ''), 120), '')
  where record_id = old.id and released_at is null;
  return old;
end $$;
drop trigger if exists custom_records_release_operator_claim on public.custom_records;
create trigger custom_records_release_operator_claim after delete on public.custom_records
  for each row execute function public.operator_claim_release_on_delete();

revoke all on function public.operator_take_lead(uuid, uuid, bigint, text, text, integer) from public, anon, authenticated;
revoke all on function public.operator_save_call(uuid, uuid, bigint, jsonb, timestamptz, boolean, timestamptz) from public, anon, authenticated;
revoke all on function public.operator_archive_lead(uuid, uuid, bigint, text, text, jsonb, text, timestamptz) from public, anon, authenticated;
revoke all on function public.operator_claim_release_on_delete() from public, anon, authenticated;
grant execute on function public.operator_take_lead(uuid, uuid, bigint, text, text, integer) to service_role;
grant execute on function public.operator_save_call(uuid, uuid, bigint, jsonb, timestamptz, boolean, timestamptz) to service_role;
grant execute on function public.operator_archive_lead(uuid, uuid, bigint, text, text, jsonb, text, timestamptz) to service_role;
