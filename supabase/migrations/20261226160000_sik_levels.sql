-- SUPER AYIQ, 2026-12-26: the level test («Daraja testi»). The owner asked on 2026-12-25 that the teacher tests every
-- student in his cabinet (blogging, math, IQ) and that the parents have the same test in @SuperIntellektBot.
-- One scale of five steps: math = the levels of mashq/hisob.js, iq = the steps of mashq/bosqich.js, blog = five marks of
-- 0–2 given by the teacher. A step says where to start the practice; it is not an IQ figure.
-- Off until sik_settings.levels = {"on": true}: then nobody sees the test and the functions below answer nothing.

create table if not exists public.sik_levels (
  id bigint generated always as identity primary key,
  child_id uuid references public.sik_children(id) on delete cascade,
  legacy_id uuid references public.sik_legacy_students(legacy_id) on delete cascade, -- a student whose parent is not in the bot yet
  part text not null check (part in ('blog', 'math', 'iq')),
  step smallint not null check (step between 1 and 5),
  right_n smallint not null default 0,
  of_n smallint not null default 0,
  detail jsonb not null default '{}'::jsonb,  -- blog: marks, note; math and iq: items [[task, step, right]], gaps, sec
  place text not null check (place in ('class', 'home')),
  by_id bigint,                               -- the teacher or the parent; for a phone in class, the teacher who made the code
  created_at timestamptz not null default now(),
  check ((child_id is null) <> (legacy_id is null)),
  check (part <> 'blog' or place = 'class')   -- only a teacher gives the blogging marks
);
create index if not exists sik_levels_child on public.sik_levels (child_id, part, created_at desc);
create index if not exists sik_levels_legacy on public.sik_levels (legacy_id, part, created_at desc);

-- the code of a lesson: any phone that has it may take the test for a student of this teacher until it runs out
create table if not exists public.sik_level_links (
  key_hash text primary key,                  -- sha256 of the key; the key itself is only in the QR code
  teacher_id bigint not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.sik_levels enable row level security;
alter table public.sik_level_links enable row level security;
revoke all on table public.sik_levels, public.sik_level_links from public, anon, authenticated;
grant all on table public.sik_levels, public.sik_level_links to service_role;

create or replace function public.sik_levels_on()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'on') = 'true' from public.sik_settings where key = 'levels'), false)
$$;

-- The latest result of each part, at a lesson and at home: { "<student>": { "math": { "class": {…}, "home": {…} } } }.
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
             || case when part = 'blog' then jsonb_build_object('marks', detail->'marks', 'note', detail->>'note') else jsonb_build_object('gaps', coalesce(detail->'gaps', '[]'::jsonb)) end as j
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
  insert into public.sik_levels (child_id, legacy_id, part, step, right_n, of_n, detail, place, by_id)
  values (p_child, case when p_child is null then p_legacy end, p_part, v_step, v_right, v_of, v_detail, p_place, p_by);
  return 'ok';
end $$;

revoke all on function public.sik_levels_on(), public.sik_levels_of(uuid[]), public.sik_level_put(uuid, uuid, text, integer, jsonb, text, bigint) from public, anon, authenticated;
grant execute on function public.sik_levels_on(), public.sik_levels_of(uuid[]), public.sik_level_put(uuid, uuid, text, integer, jsonb, text, bigint) to service_role;

insert into public.sik_settings (key, value) values ('levels', '{"on": false}'::jsonb) on conflict (key) do nothing;
