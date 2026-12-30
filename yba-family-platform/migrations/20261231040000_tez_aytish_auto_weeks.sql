-- The module of the week opens by itself (owner, 2026-12-31): nobody has to pick it for the lesson and the homework to
-- open on the group's lesson days. For every live group: this week's row is made when there is none, and next week's row
-- is kept on the module that follows in the programme's order (tez_aytish_modules.sort, round and round).
-- A row the teacher picked (set_by is not null) is never touched, and the order goes on from the teacher's pick.
-- Starts at the moment in tez_aytish_settings 'auto_weeks' (ISO time); without the row nothing is done.
-- Project trxnsqpdekokqvtefxlt.
create or replace function public.tez_aytish_auto_weeks(p_now timestamptz default now())
returns integer language plpgsql security definer set search_path to '' as $function$
declare
  v_from timestamptz;
  v_week date := date_trunc('week', p_now at time zone 'Asia/Tashkent')::date;
  v_n integer := 0;
  v_rows integer;
  g record;
  v_step integer;
  v_target date;
  v_prev text;
  v_next text;
begin
  select s.value::timestamptz into v_from from public.tez_aytish_settings s where s.key = 'auto_weeks';
  if v_from is null or p_now < v_from then return 0; end if;
  for g in select id from public.tez_aytish_groups where archived_at is null and cardinality(lesson_days) > 0 loop
    for v_step in 0..1 loop
      v_target := v_week + 7 * v_step;
      v_prev := null; v_next := null;
      select w.module_id into v_prev from public.tez_aytish_group_weeks w
        where w.group_id = g.id and w.week_start < v_target order by w.week_start desc limit 1;
      -- the active module after the last one of the group; past the end, or for a new group, the first one
      select m.id into v_next from public.tez_aytish_modules m
        left join public.tez_aytish_modules p on p.id = v_prev
        where m.active and cardinality(m.twister_ids) > 0
        order by (p.id is not null and (m.sort, m.id) > (p.sort, p.id)) desc, m.sort, m.id limit 1;
      if v_next is null then exit; end if;
      if v_step = 0 then
        insert into public.tez_aytish_group_weeks (group_id, week_start, module_id, set_by) values (g.id, v_target, v_next, null)
          on conflict (group_id, week_start) do nothing;
      else
        insert into public.tez_aytish_group_weeks as t (group_id, week_start, module_id, set_by) values (g.id, v_target, v_next, null)
          on conflict (group_id, week_start) do update set module_id = excluded.module_id, set_at = now()
          where t.set_by is null and t.module_id <> excluded.module_id;
      end if;
      get diagnostics v_rows = row_count;
      v_n := v_n + v_rows;
    end loop;
  end loop;
  return v_n;
end $function$;
revoke all on function public.tez_aytish_auto_weeks(timestamptz) from public, anon, authenticated;

insert into public.tez_aytish_settings (key, value) values ('auto_weeks', '2027-01-06T00:00:00+05:00')
  on conflict (key) do nothing;
select cron.schedule('tez-aytish-auto-weeks', '*/10 * * * *', 'select public.tez_aytish_auto_weeks()');
