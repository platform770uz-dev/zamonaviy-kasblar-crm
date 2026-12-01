-- Собеседования из раздела «Вакансии» → Google Календарь владельца (функция gcal-sync; просьба владельца 2026-12-01:
-- «календарь мой личный, поэтому только по вакансиям: назначил встречу — она должна показаться»).
-- gcal_events — какое событие календаря стоит за каким кандидатом. Только для service_role (RLS включён, политик нет).
-- Триггеры зовут функцию через net.http_post, как notify_call_result. Запрос уходит только после фиксации транзакции,
-- а любые ошибки здесь гасятся предупреждением: календарь не должен мешать записать звонок или карточку.

create table if not exists public.gcal_events (
  candidate text primary key,            -- uid кандидата в CRM: c:<id записи> или m:<meta_lead_id>
  calendar_id text not null,
  event_id text not null,
  call_id bigint,                        -- звонок hr_calls, по которому стоит событие
  starts_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'cancelled', 'done')),
  last_error text,
  updated_at timestamptz not null default now()
);
alter table public.gcal_events enable row level security;
revoke all on public.gcal_events from anon, authenticated;

create or replace function public.gcal_sync_post(p_candidate text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform net.http_post(
    url := 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/gcal-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-crm-secret', (select qiymat from public.crm_maxfiy where kalit = 'tg_ichki')),
    body := jsonb_build_object('candidate', p_candidate),
    timeout_milliseconds := 30000);
exception when others then
  raise warning 'gcal_sync_post: %', sqlerrm;
end;
$$;

-- Новый звонок кандидату: «Пригласили на собеседование» ставит или переносит событие, отказного вида — убирает его.
create or replace function public.hr_calls_gcal()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform public.gcal_sync_post(new.candidate);
  return new;
end;
$$;

-- Кандидат с событием в календаре удалён или сменил полку (например, вручную на «Отказ») — функция сверит заново.
create or replace function public.custom_records_gcal()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_candidate text := 'c:' || old.id::text;
begin
  begin
    if exists (select 1 from public.gcal_events e where e.candidate = v_candidate and e.status = 'active') then
      if tg_op = 'DELETE' then
        perform public.gcal_sync_post(v_candidate);
      elsif (new.values ->> 'Holat') is distinct from (old.values ->> 'Holat') then
        perform public.gcal_sync_post(v_candidate);
      end if;
    end if;
  exception when others then
    raise warning 'custom_records_gcal: %', sqlerrm;
  end;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.gcal_sync_post(text) from public, anon, authenticated;
revoke all on function public.hr_calls_gcal() from public, anon, authenticated;
revoke all on function public.custom_records_gcal() from public, anon, authenticated;

drop trigger if exists hr_calls_gcal on public.hr_calls;
create trigger hr_calls_gcal
  after insert on public.hr_calls
  for each row
  when (new.result in ('interview', 'refused', 'not_fit', 'wrong_number', 'no_show'))
  execute function public.hr_calls_gcal();

drop trigger if exists custom_records_gcal on public.custom_records;
create trigger custom_records_gcal
  after update or delete on public.custom_records
  for each row
  when (old.tab_id = '5631f830-18bd-41dd-9fac-dc7c21baff7b'::uuid)
  execute function public.custom_records_gcal();
