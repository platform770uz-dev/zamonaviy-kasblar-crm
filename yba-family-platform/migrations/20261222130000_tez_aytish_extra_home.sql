-- Project trxnsqpdekokqvtefxlt (yba-family-platform), 2026-12-22, owner's New Year gift: a second module of 5 tongue
-- twisters a week at home. It opens `after_days` days after the week's last lesson and closes with the next lesson.
-- Off: update tez_aytish_settings set value = '{"on": false}' where key = 'extra_home';  an end day: "until": "YYYY-MM-DD".
create table if not exists public.tez_aytish_extra_weeks (
  group_id uuid not null references public.tez_aytish_groups(id) on delete cascade,
  week_start date not null check (extract(isodow from week_start) = 1),
  module_id text not null references public.tez_aytish_modules(id),
  set_at timestamptz not null default now(),
  primary key (group_id, week_start)
);
alter table public.tez_aytish_extra_weeks enable row level security;
revoke all on table public.tez_aytish_extra_weeks from anon, authenticated;
grant select, insert, update, delete on table public.tez_aytish_extra_weeks to service_role;

insert into public.tez_aytish_settings (key, value) values ('extra_home', '{"on": true, "from": "2026-12-20", "after_days": 2}')
on conflict (key) do nothing;

-- The tongue twisters of the extra set open for this lesson, or an empty list. The module is the one the group has
-- not had for the longest time, in class or as an extra set; never the module the teacher picked for this week, which
-- this function does not touch. The choice is kept, so it stays the same until the next lesson.
create or replace function public.tez_aytish_extra_of(p_group uuid, p_lesson date, p_today date default null)
returns integer[] language plpgsql security definer set search_path = '' as $$
declare
  v_real date := (now() at time zone 'Asia/Tashkent')::date;
  v_today date := coalesce(p_today, (now() at time zone 'Asia/Tashkent')::date);
  v_cfg jsonb;
  v_week date := date_trunc('week', p_lesson::timestamp)::date;
  v_module text;
  v_extra text;
  v_ids integer[];
begin
  select s.value::jsonb into v_cfg from public.tez_aytish_settings s where s.key = 'extra_home';
  if v_cfg is null or not coalesce((v_cfg->>'on')::boolean, false) then return '{}'; end if;
  if p_lesson < coalesce((v_cfg->>'from')::date, p_lesson) or p_lesson > coalesce((v_cfg->>'until')::date, p_lesson) then return '{}'; end if;
  if v_today < p_lesson + coalesce((v_cfg->>'after_days')::integer, 2) then return '{}'; end if;
  select w.module_id into v_module from public.tez_aytish_group_weeks w where w.group_id = p_group and w.week_start = v_week;
  if v_module is null then return '{}'; end if;
  select e.module_id into v_extra from public.tez_aytish_extra_weeks e where e.group_id = p_group and e.week_start = v_week;
  if v_extra is null or v_extra = v_module then
    select m.id into v_extra
    from public.tez_aytish_modules m
    left join lateral (
      select max(u.week_start) as last from (
        select g.week_start from public.tez_aytish_group_weeks g where g.group_id = p_group and g.module_id = m.id and g.week_start < v_week
        union all
        select x.week_start from public.tez_aytish_extra_weeks x where x.group_id = p_group and x.module_id = m.id and x.week_start < v_week
      ) u
    ) l on true
    where m.active and m.id <> v_module
    order by l.last nulls first, m.sort limit 1;
    if v_extra is null then return '{}'; end if;
    if v_today = v_real then -- a self-test that looks ahead of the calendar keeps nothing
      insert into public.tez_aytish_extra_weeks as t (group_id, week_start, module_id) values (p_group, v_week, v_extra)
      on conflict (group_id, week_start) do update set module_id = excluded.module_id, set_at = now() where t.module_id = v_module;
      select e.module_id into v_extra from public.tez_aytish_extra_weeks e where e.group_id = p_group and e.week_start = v_week;
    end if;
  end if;
  select m.twister_ids::integer[] into v_ids from public.tez_aytish_modules m where m.id = v_extra;
  return coalesce(v_ids, '{}');
end $$;
revoke all on function public.tez_aytish_extra_of(uuid, date, date) from public, anon, authenticated;
grant execute on function public.tez_aytish_extra_of(uuid, date, date) to service_role;
