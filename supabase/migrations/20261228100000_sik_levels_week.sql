-- «Daraja testi» at home: once a week (the owner, 2026-12-27: children took the test again and again on one day).
-- sik_settings.levels.home_days = how many days a part waits after a result at home; no number or 0 = no limit, as before.
-- The wait is counted in days of Tashkent: taken on December 27, open again on January 3 from 00:00. Math and logic wait
-- each on its own, so a test left in the middle can be finished. Results at a lesson (phone, paper, marks) have no wait.

create or replace function public.sik_level_next(p_at timestamptz)
returns date language sql stable security definer set search_path = '' as $$
  select (p_at at time zone 'Asia/Tashkent')::date + (select (value->>'home_days')::integer from public.sik_settings where key = 'levels' and value->>'home_days' ~ '^[1-9][0-9]?$')
$$;
revoke all on function public.sik_level_next(timestamptz) from public, anon, authenticated;
grant execute on function public.sik_level_next(timestamptz) to service_role;

-- The latest result of each part, at a lesson and at home: { "<student>": { "math": { "class": {…}, "home": {…} } } }.
-- "next" stands at a home result only while the wait lasts: the day from which this part may be taken at home again.
-- A student of Tez aytish who came to the bot keeps the results he got before that. Null while the test is off.
create or replace function public.sik_levels_of(p_ids uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  with rows as (
    select w.id as who, l.*
      from unnest(p_ids) w(id)
      join public.sik_levels l on l.child_id = w.id or l.legacy_id = w.id
        or l.legacy_id in (select s.legacy_id from public.sik_legacy_students s where s.child_id = w.id)
  ), last as (
    select distinct on (who, part, place) who, part, place,
           jsonb_build_object('step', step, 'right', right_n, 'of', of_n, 'at', created_at)
             || case when part = 'blog' then jsonb_build_object('marks', detail->'marks', 'note', detail->>'note') else jsonb_build_object('gaps', coalesce(detail->'gaps', '[]'::jsonb)) end
             || case when place = 'home' and public.sik_level_next(created_at) > (now() at time zone 'Asia/Tashkent')::date then jsonb_build_object('next', public.sik_level_next(created_at)) else '{}'::jsonb end as j
      from rows order by who, part, place, created_at desc, id desc
  ), parts as (
    select who, part, jsonb_object_agg(place, j) as j from last group by who, part
  )
  select case when public.sik_levels_on() then coalesce((select jsonb_object_agg(who, p) from (select who, jsonb_object_agg(part, j) as p from parts group by who) x), '{}'::jsonb) end
$$;

-- One result. The step of the blogging part and the number of right answers are counted here, not taken from the phone.
create or replace function public.sik_level_put(p_child uuid, p_legacy uuid, p_part text, p_step integer, p_detail jsonb, p_place text, p_by bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_marks jsonb; v_sum integer; v_items jsonb; v_right integer := 0; v_of integer := 0; v_step integer := p_step; v_detail jsonb;
  v_at timestamptz; v_last jsonb;
begin
  if not public.sik_levels_on() then return 'off'; end if;
  if p_part = 'blog' then
    if p_place <> 'class' then return 'place'; end if;
    v_marks := p_detail->'marks';
    if v_marks is null or (select count(*) from unnest(array['nutq', 'kadr', 'reja', 'montaj', 'sotuv']) k where coalesce(v_marks->>k, '') ~ '^[012]$') <> 5 then return 'marks'; end if;
    select sum((v_marks->>k)::integer) into v_sum from unnest(array['nutq', 'kadr', 'reja', 'montaj', 'sotuv']) k;
    v_step := greatest(1, ceil(v_sum / 2.0)::integer); v_right := v_sum; v_of := 10;
    v_detail := jsonb_build_object('marks', (select jsonb_object_agg(k, (v_marks->>k)::integer) from unnest(array['nutq', 'kadr', 'reja', 'montaj', 'sotuv']) k), 'note', nullif(left(trim(coalesce(p_detail->>'note', '')), 200), ''));
  elsif p_part in ('math', 'iq') then
    v_items := p_detail->'items';
    if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) not between 6 and 12 then return 'items'; end if;
    if exists (select 1 from jsonb_array_elements(v_items) x where jsonb_typeof(x) <> 'array' or coalesce(x->>0, '') !~ '^[a-z0-9.]{1,12}$' or coalesce(x->>1, '') !~ '^[1-5]$' or coalesce(x->>2, '') !~ '^[01]$') then return 'items'; end if;
    if v_step is null or v_step not between 1 and 5 then return 'step'; end if;
    select count(*) filter (where x->>2 = '1'), count(*) into v_right, v_of from jsonb_array_elements(v_items) x;
    v_detail := jsonb_build_object('items', v_items, 'sec', least(3600, greatest(0, coalesce(nullif(regexp_replace(coalesce(p_detail->>'sec', ''), '[^0-9].*$', ''), '')::numeric, 0)))::integer,
      'gaps', coalesce((select jsonb_agg(left(g, 40)) from (select g from jsonb_array_elements_text(case when jsonb_typeof(p_detail->'gaps') = 'array' then p_detail->'gaps' else '[]'::jsonb end) g limit 3) y), '[]'::jsonb));
  else return 'part'; end if;
  -- a phone that sends the same again and again fills nothing
  if (select count(*) from public.sik_levels l where l.part = p_part and l.created_at > now() - interval '1 day' and (l.child_id = p_child or l.legacy_id = p_legacy)) >= 12 then return 'limit'; end if;
  -- at home each part has its own wait; a second sending of the same answers (the reply got lost) is saved already
  if p_place = 'home' then
    select l.created_at, l.detail->'items' into v_at, v_last from public.sik_levels l where l.part = p_part and l.place = 'home' and l.child_id = p_child order by l.created_at desc, l.id desc limit 1;
    if public.sik_level_next(v_at) > (now() at time zone 'Asia/Tashkent')::date then return case when v_last = v_items then 'ok' else 'week' end; end if;
  end if;
  insert into public.sik_levels (child_id, legacy_id, part, step, right_n, of_n, detail, place, by_id)
  values (p_child, case when p_child is null then p_legacy end, p_part, v_step, v_right, v_of, v_detail, p_place, p_by);
  return 'ok';
end $$;
