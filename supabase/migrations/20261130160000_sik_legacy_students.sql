-- Super Intellekt Kids, 2026-11-30 (owner's two surveys of the day):
-- 1. The Tez aytish students (project trxnsqpdekokqvtefxlt: the trainer, KidsCast, «Dars yo'li») move here with every
--    result: the students of the group; their «Keldi», homework, stars in class and «Barakalla» become Super Ayiq points
--    by the bot's own rules, and the whole old history is kept apart. Each active student belongs to the teacher of his
--    group, who becomes a teacher of the teachers' bot at once. While the old bots keep working, the new results follow
--    every hour (cron sik-legacy-sync → sik-teacher ?legacy=1, which reads tez-legacy-export) without doubles.
--    A child appears at his parent: at the parent the family bot linked (his Telegram is known) at once; at a parent
--    of @SuperIntellektBot who shares the same phone (trigger on sik_parents); or by the teacher's invitation.
-- 2. A teacher adds students himself: takes a child of the bot that has no teacher, or invites a family
--    (sik_invites.teacher_id; for a waiting Tez aytish student also legacy_id). The owners get a message; only the
--    owner takes a student away. sik_teacher_students.how / told_at: who linked the child, and whether the teacher and
--    the owners heard of it (the sik-teacher tick tells them about the links made outside the page).

alter table public.sik_teacher_students add column if not exists how text;
alter table public.sik_teacher_students add column if not exists told_at timestamptz;
update public.sik_teacher_students set how = coalesce(how, 'owner'), told_at = coalesce(told_at, since);
comment on column public.sik_teacher_students.how is 'Who linked the child: owner (assigned in the page), teacher (took a child of the bot), invite (the family came by the teacher''s invitation), legacy (moved from Tez aytish).';
comment on column public.sik_teacher_students.told_at is 'When the teacher and the owners were told about this link (null: the sik-teacher tick tells them).';
create index if not exists sik_teacher_students_untold on public.sik_teacher_students (since) where told_at is null;

alter table public.sik_invites add column if not exists teacher_id bigint;
alter table public.sik_invites add column if not exists legacy_id uuid;
comment on column public.sik_invites.teacher_id is 'An invitation a teacher made: the children become students (status student) of this teacher when the parent comes.';
comment on column public.sik_invites.legacy_id is 'The Tez aytish student (sik_legacy_students) the teacher invited: he comes with his results.';

create table if not exists public.sik_legacy_students (
  legacy_id uuid primary key,
  name text not null,
  age integer,
  age_guessed boolean not null default false,
  active boolean not null default true,
  phone text,
  phone_key text,
  group_id uuid,
  group_name text,
  teacher_id bigint,
  teacher_name text,
  teacher_username text,
  links jsonb not null default '[]'::jsonb,
  child_id uuid references public.sik_children(id) on delete set null,
  parent_id bigint,
  attached_at timestamptz,
  attached_by text,
  synced_at timestamptz not null default now()
);
comment on table public.sik_legacy_students is 'Super Intellekt Kids: the students of the old Tez aytish platform (tez_aytish_students of project trxnsqpdekokqvtefxlt) and the child each became here. links = the parents the family bot linked [{telegram_id, name, username, linked_at}]; attached_by = invite | link | phone.';
create index if not exists sik_legacy_students_phone on public.sik_legacy_students (phone_key) where child_id is null;
create index if not exists sik_legacy_students_parent on public.sik_legacy_students (parent_id) where parent_id is not null;
create unique index if not exists sik_legacy_students_child on public.sik_legacy_students (child_id) where child_id is not null;
alter table public.sik_legacy_students enable row level security;
revoke all on table public.sik_legacy_students from anon, authenticated;

create table if not exists public.sik_legacy_events (
  ref text primary key,
  legacy_id uuid not null references public.sik_legacy_students(legacy_id) on delete cascade,
  kind text not null check (kind in ('attend', 'lesson', 'home', 'praise', 'bonus')),
  at timestamptz not null,
  day date not null,
  stars integer,
  twister_id integer,
  data jsonb,
  synced_at timestamptz not null default now()
);
comment on table public.sik_legacy_events is 'Super Intellekt Kids: the whole history of the old Tez aytish students — every «Keldi» (attend), every attempt in class (lesson) and at home (home), every «Barakalla» (praise) and other bonus. ref = the old row (att:<student>:<day>, try:<attempt id>, bonus:<student>:<kind>:<ref>).';
create index if not exists sik_legacy_events_student on public.sik_legacy_events (legacy_id, kind, day);
alter table public.sik_legacy_events enable row level security;
revoke all on table public.sik_legacy_events from anon, authenticated;

-- Attaches the students that can be attached and turns their history into Super Ayiq points, by the bot's rules:
--   welcome 10 (as every child gets); «Keldi» 10 a lesson (as the bot's «Keldi»); the tongue twisters in class — the
--   best stars of each twister of the lesson, as a bonus; homework — one tongue twister a day: the day's best passed
--   attempt goes into sik_dz with 5 + stars (a better attempt adds the missing stars, as in the bot), every 7th day in a
--   row +20; «Barakalla» 5.
-- Safe to run again: the points carry the refs of the old rows (sik_points is unique on child_id + ref) and the homework
-- uses the bot's own refs (dz:<day>, dz:<day>:<stars>, streak:<day>), so nothing is counted twice.
create or replace function public.sik_legacy_apply()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  st record;
  v_parent bigint;
  v_how text;
  v_child uuid;
  v_link jsonb;
  v_staff text;
  v_attached integer := 0;
  v_points integer := 0;
  v_n integer;
begin
  perform pg_advisory_xact_lock(7426006);
  perform set_config('sik.legacy_running', '1', true); -- the sik_parents trigger stays quiet while this runs
  for st in select * from public.sik_legacy_students where child_id is null order by name loop
    v_parent := null; v_how := null; v_child := null;
    -- 1) the family took the teacher's invitation for this student
    select i.used_by into v_parent from public.sik_invites i
    where i.legacy_id = st.legacy_id and i.used_by is not null order by i.used_at desc nulls last limit 1;
    if v_parent is not null then v_how := 'invite'; end if;
    -- 2) the parent the family bot linked: his Telegram is known, the child is at him at once. The staff who linked
    --    themselves to a child to try the family bot (the owner, a teacher) are not parents.
    v_link := null;
    select l.value into v_link from jsonb_array_elements(st.links) with ordinality as l(value, n)
    where coalesce(l.value->>'telegram_id', '') ~ '^\d{5,15}$'
      and not exists (select 1 from public.tg_chatlar c where c.chat_id::text = l.value->>'telegram_id')
      and not exists (select 1 from public.sik_staff f where f.telegram_id::text = l.value->>'telegram_id')
      and not exists (select 1 from public.sik_legacy_students t where t.teacher_id::text = l.value->>'telegram_id')
    order by l.n limit 1;
    if v_parent is null and v_link is not null then
      v_parent := (v_link->>'telegram_id')::bigint; v_how := 'link';
      insert into public.sik_parents (telegram_id, tg_name, username, parent_name, phone, phone_key, source, state)
      values (v_parent, nullif(left(coalesce(v_link->>'name', ''), 80), ''), nullif(left(coalesce(v_link->>'username', ''), 60), ''),
              nullif(left(coalesce(v_link->>'name', ''), 80), ''), case when st.phone_key is not null then '+998' || st.phone_key end, st.phone_key, 'tez_aytish', 'done')
      on conflict (telegram_id) do nothing;
    end if;
    -- 3) a parent of the bot with the same phone
    if v_parent is null and st.phone_key is not null then
      select p.telegram_id into v_parent from public.sik_parents p where p.phone_key = st.phone_key order by p.updated_at desc limit 1;
      if v_parent is not null then v_how := 'phone'; end if;
    end if;
    continue when v_parent is null;
    select c.id into v_child from public.sik_children c where c.parent_id = v_parent and lower(c.name) = lower(st.name) order by c.created_at limit 1;
    if v_child is null then
      insert into public.sik_children (parent_id, name, age, status)
      values (v_parent, st.name, least(18, greatest(3, coalesce(st.age, 10))), case when st.active then 'student' else 'left' end)
      returning id into v_child;
    elsif st.active then
      update public.sik_children set status = 'student', access_until = null, updated_at = now() where id = v_child and status <> 'student';
    end if;
    continue when exists (select 1 from public.sik_legacy_students x where x.child_id = v_child); -- that child already carries another student
    update public.sik_legacy_students set child_id = v_child, parent_id = v_parent, attached_at = now(), attached_by = v_how, age_guessed = (st.age is null)
    where legacy_id = st.legacy_id;
    -- an active student: the teacher of his group is a teacher of the teachers' bot (unless the owner rejected him) and
    -- the child is his (a child that already has a teacher keeps him)
    if st.active and st.teacher_id is not null then
      v_staff := null;
      select f.status into v_staff from public.sik_staff f where f.telegram_id = st.teacher_id;
      if v_staff is null then
        insert into public.sik_staff (telegram_id, role, name, username, status, decided_at)
        values (st.teacher_id, 'teacher', st.teacher_name, st.teacher_username, 'active', now());
        v_staff := 'active';
      elsif v_staff = 'pending' then
        update public.sik_staff set status = 'active', decided_at = now() where telegram_id = st.teacher_id;
        v_staff := 'active';
      end if;
      if v_staff = 'active' then
        insert into public.sik_teacher_students (child_id, teacher_id, since, how) values (v_child, st.teacher_id, now(), 'legacy') on conflict (child_id) do nothing;
      end if;
    end if;
    v_attached := v_attached + 1;
  end loop;

  -- welcome, as every child of the bot gets
  insert into public.sik_points (child_id, kind, points, note, ref, created_at)
  select s.child_id, 'welcome', 10, 'Xush kelibsiz', 'welcome', coalesce(s.attached_at, now())
  from public.sik_legacy_students s where s.child_id is not null
  on conflict (child_id, ref) do nothing;
  get diagnostics v_n = row_count; v_points := v_points + v_n;
  -- «Keldi»: 10 points a lesson
  insert into public.sik_points (child_id, kind, points, note, ref, created_at)
  select s.child_id, 'attend', 10, 'Darsga keldi (Tez aytish)', 'legacy:attend:' || e.day, min(e.at)
  from public.sik_legacy_events e join public.sik_legacy_students s on s.legacy_id = e.legacy_id
  where e.kind = 'attend' and s.child_id is not null
  group by s.child_id, e.day
  on conflict (child_id, ref) do nothing;
  get diagnostics v_n = row_count; v_points := v_points + v_n;
  -- the tongue twisters in class: the best stars of each twister of the lesson (a re-judged attempt can raise them)
  insert into public.sik_points as sp (child_id, kind, points, note, ref, created_at)
  select x.child_id, 'bonus', x.pts, 'Darsda tez aytish: ' || x.pts || '⭐', 'legacy:lesson:' || x.day, x.at
  from (
    select s.child_id, e.day, sum(e.best)::integer as pts, max(e.at) as at
    from (select legacy_id, day, twister_id, max(stars) as best, max(at) as at from public.sik_legacy_events where kind = 'lesson' and stars is not null group by 1, 2, 3) e
    join public.sik_legacy_students s on s.legacy_id = e.legacy_id
    where s.child_id is not null group by s.child_id, e.day
  ) x
  where x.pts > 0
  on conflict (child_id, ref) do update set points = excluded.points, note = excluded.note where sp.points < excluded.points;
  get diagnostics v_n = row_count; v_points := v_points + v_n;
  -- the homework: the day's best attempt that counts (passed, or at least one star — as in the bot) into sik_dz,
  -- 5 + stars; a day the bot already has keeps its row and gets the missing stars below
  create temporary table if not exists sik_legacy_home_best (child_id uuid, day date, twister_id integer, stars integer, at timestamptz) on commit drop;
  truncate sik_legacy_home_best;
  insert into sik_legacy_home_best
  select distinct on (s.child_id, e.day) s.child_id, e.day, e.twister_id, coalesce(e.stars, 0), e.at
  from public.sik_legacy_events e join public.sik_legacy_students s on s.legacy_id = e.legacy_id
  where e.kind = 'home' and s.child_id is not null and (coalesce(e.stars, 0) >= 1 or coalesce((e.data->>'passed')::boolean, false))
  order by s.child_id, e.day, coalesce(e.stars, 0) desc, e.at;
  insert into public.sik_dz (child_id, day, twister_id, stars, points, created_at)
  select b.child_id, b.day, b.twister_id, b.stars, 5 + b.stars, b.at from sik_legacy_home_best b
  on conflict (child_id, day) do nothing;
  insert into public.sik_points (child_id, kind, points, note, ref, created_at)
  select d.child_id, 'dz', d.points, 'Tez aytish ' || d.stars || '⭐', 'dz:' || d.day, d.created_at
  from public.sik_dz d join sik_legacy_home_best b on b.child_id = d.child_id and b.day = d.day
  on conflict (child_id, ref) do nothing;
  get diagnostics v_n = row_count; v_points := v_points + v_n;
  with up as (
    update public.sik_dz d set stars = b.stars, points = 5 + b.stars, twister_id = b.twister_id
    from sik_legacy_home_best b, public.sik_dz o
    where d.child_id = b.child_id and d.day = b.day and o.child_id = d.child_id and o.day = d.day and d.stars < b.stars
    returning d.child_id, d.day, b.stars as now_stars, o.stars as was_stars, b.at
  )
  insert into public.sik_points (child_id, kind, points, note, ref, created_at)
  select u.child_id, 'dz', u.now_stars - u.was_stars, 'Tez aytish ' || u.now_stars || '⭐', 'dz:' || u.day || ':' || u.now_stars, u.at from up u
  on conflict (child_id, ref) do nothing;
  get diagnostics v_n = row_count; v_points := v_points + v_n;
  -- every 7th day in a row with homework: +20, as the bot gives (counted on the days the homework came from Tez aytish)
  insert into public.sik_points (child_id, kind, points, note, ref, created_at)
  select x.child_id, 'streak', 20, x.n || ' kun ketma-ket', 'streak:' || x.day, x.at
  from (
    select q.child_id, q.day, q.at, row_number() over (partition by q.child_id, q.grp order by q.day) as n
    from (select d.child_id, d.day, d.created_at as at, d.day - (row_number() over (partition by d.child_id order by d.day))::integer as grp
          from public.sik_dz d where d.child_id in (select l.child_id from public.sik_legacy_students l where l.child_id is not null)) q
  ) x
  where x.n % 7 = 0 and exists (select 1 from sik_legacy_home_best b where b.child_id = x.child_id and b.day = x.day)
  on conflict (child_id, ref) do nothing;
  get diagnostics v_n = row_count; v_points := v_points + v_n;
  -- «Barakalla»: 5 points
  insert into public.sik_points (child_id, kind, points, note, ref, created_at)
  select s.child_id, 'bonus', 5, 'Barakalla (Tez aytish)', 'legacy:' || e.ref, e.at
  from public.sik_legacy_events e join public.sik_legacy_students s on s.legacy_id = e.legacy_id
  where e.kind = 'praise' and s.child_id is not null
  on conflict (child_id, ref) do nothing;
  get diagnostics v_n = row_count; v_points := v_points + v_n;

  perform set_config('sik.legacy_running', '', true);
  return jsonb_build_object('attached', v_attached, 'points_rows', v_points,
    'waiting', (select count(*) from public.sik_legacy_students where child_id is null and active),
    'children', (select count(*) from public.sik_legacy_students where child_id is not null));
end $$;

-- What the old project's tez-legacy-export returns: the students with their group's teacher and linked parents, and
-- every result. Written into sik_legacy_students / sik_legacy_events (again and again, without doubles), then applied.
create or replace function public.sik_legacy_import(p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  g jsonb;
  t jsonb;
  v_digits text;
  v_teacher bigint;
  v_students integer := 0;
  v_before integer;
begin
  perform pg_advisory_xact_lock(7426005);
  select count(*) into v_before from public.sik_legacy_events;
  for r in select value from jsonb_array_elements(coalesce(p_data->'students', '[]'::jsonb)) loop
    continue when coalesce(r->>'id', '') !~ '^[0-9a-f-]{36}$' or btrim(concat_ws(' ', r->>'first_name', r->>'last_name')) = '';
    v_digits := regexp_replace(coalesce(r->>'parent_phone', ''), '\D', '', 'g');
    g := null; t := null; v_teacher := null;
    select x into g from jsonb_array_elements(coalesce(p_data->'groups', '[]'::jsonb)) x where x->>'id' = r->>'group_id' limit 1;
    if coalesce(g->>'teacher_id', '') ~ '^\d{5,15}$' then v_teacher := (g->>'teacher_id')::bigint; end if;
    select x into t from jsonb_array_elements(coalesce(p_data->'teachers', '[]'::jsonb)) x where x->>'telegram_user_id' = v_teacher::text limit 1;
    insert into public.sik_legacy_students as ls (legacy_id, name, age, active, phone, phone_key, group_id, group_name, teacher_id, teacher_name, teacher_username, links, synced_at)
    values (
      (r->>'id')::uuid,
      left(btrim(concat_ws(' ', nullif(btrim(r->>'first_name'), ''), nullif(btrim(r->>'last_name'), ''))), 80),
      case when coalesce(r->>'age', '') ~ '^\d{1,2}$' then (r->>'age')::integer end,
      coalesce((r->>'active')::boolean, true),
      nullif(left(btrim(coalesce(r->>'parent_phone', '')), 40), ''),
      case when length(v_digits) >= 9 then right(v_digits, 9) end,
      case when coalesce(r->>'group_id', '') ~ '^[0-9a-f-]{36}$' then (r->>'group_id')::uuid end,
      nullif(left(coalesce(g->>'name', ''), 80), ''),
      v_teacher,
      nullif(left(coalesce(t->>'name', ''), 80), ''),
      nullif(left(coalesce(t->>'username', ''), 60), ''),
      coalesce((select jsonb_agg(jsonb_build_object('telegram_id', (l->>'telegram_user_id')::bigint, 'name', left(coalesce(l->>'name', ''), 80), 'username', left(coalesce(l->>'username', ''), 60), 'linked_at', l->>'linked_at') order by l->>'linked_at')
                from jsonb_array_elements(coalesce(p_data->'links', '[]'::jsonb)) l
                where l->>'student_id' = r->>'id' and coalesce((l->>'active')::boolean, true) and coalesce(l->>'telegram_user_id', '') ~ '^\d{5,15}$'), '[]'::jsonb),
      now())
    on conflict (legacy_id) do update set name = excluded.name, age = excluded.age, active = excluded.active, phone = excluded.phone, phone_key = excluded.phone_key,
      group_id = excluded.group_id, group_name = excluded.group_name, teacher_id = excluded.teacher_id, teacher_name = excluded.teacher_name,
      teacher_username = excluded.teacher_username, links = excluded.links, synced_at = now();
    v_students := v_students + 1;
  end loop;

  insert into public.sik_legacy_events (ref, legacy_id, kind, at, day, data)
  select 'att:' || (a->>'student_id') || ':' || (a->>'lesson_key'), (a->>'student_id')::uuid, 'attend',
         coalesce((a->>'marked_at')::timestamptz, ((a->>'lesson_key')::date + time '14:00') at time zone 'Asia/Tashkent'), (a->>'lesson_key')::date,
         jsonb_build_object('status', a->>'status')
  from jsonb_array_elements(coalesce(p_data->'attendance', '[]'::jsonb)) a
  where a->>'status' = 'keldi' and coalesce(a->>'lesson_key', '') ~ '^\d{4}-\d{2}-\d{2}$'
    and exists (select 1 from public.sik_legacy_students s where s.legacy_id::text = a->>'student_id')
  on conflict (ref) do nothing;

  insert into public.sik_legacy_events as le (ref, legacy_id, kind, at, day, stars, twister_id, data)
  select 'try:' || (x->>'id'), (x->>'student_id')::uuid, case when x->>'kind' = 'home' then 'home' else 'lesson' end,
         (x->>'created_at')::timestamptz,
         case when x->>'kind' is distinct from 'home' and coalesce(x->>'lesson_key', '') ~ '^\d{4}-\d{2}-\d{2}$' then (x->>'lesson_key')::date
              else ((x->>'created_at')::timestamptz at time zone 'Asia/Tashkent')::date end,
         case when coalesce(x->>'stars', '') ~ '^\d$' then least(3, (x->>'stars')::integer) end,
         case when coalesce(x->>'twister_id', '') ~ '^\d{1,9}$' then (x->>'twister_id')::integer end,
         jsonb_build_object('stage', x->>'stage', 'passed', x->'passed', 'kind', x->>'kind', 'lesson_key', x->>'lesson_key')
  from jsonb_array_elements(coalesce(p_data->'attempts', '[]'::jsonb)) x
  where coalesce(x->>'id', '') ~ '^[0-9a-f-]{36}$' and coalesce(x->>'created_at', '') <> ''
    and exists (select 1 from public.sik_legacy_students s where s.legacy_id::text = x->>'student_id')
  on conflict (ref) do update set stars = excluded.stars, data = excluded.data
    where le.stars is distinct from excluded.stars or le.data is distinct from excluded.data; -- the old trainer re-judges an attempt sometimes

  insert into public.sik_legacy_events (ref, legacy_id, kind, at, day, data)
  select 'bonus:' || (b->>'student_id') || ':' || (b->>'kind') || ':' || coalesce(b->>'ref', b->>'created_at'), (b->>'student_id')::uuid,
         case when b->>'kind' = 'praise' then 'praise' else 'bonus' end,
         (b->>'created_at')::timestamptz, ((b->>'created_at')::timestamptz at time zone 'Asia/Tashkent')::date,
         jsonb_build_object('kind', b->>'kind', 'kg', b->'kg', 'season', b->>'season', 'note', left(coalesce(b->>'note', ''), 200))
  from jsonb_array_elements(coalesce(p_data->'bonuses', '[]'::jsonb)) b
  where coalesce(b->>'created_at', '') <> '' and coalesce(b->>'kind', '') <> ''
    and exists (select 1 from public.sik_legacy_students s where s.legacy_id::text = b->>'student_id')
  on conflict (ref) do nothing;

  return jsonb_build_object('students', v_students, 'new_events', (select count(*) from public.sik_legacy_events) - v_before,
    'events', (select count(*) from public.sik_legacy_events)) || public.sik_legacy_apply();
end $$;

-- The teacher's invitation for a waiting Tez aytish student was taken: sik-lite made the child (by the name in the
-- invitation), this ties the old student to it and brings his results. A child that already carries a student, or a
-- student already attached elsewhere, is left as it is.
create or replace function public.sik_legacy_attach(p_legacy uuid, p_child uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_parent bigint;
begin
  perform pg_advisory_xact_lock(7426006);
  select c.parent_id into v_parent from public.sik_children c where c.id = p_child;
  if v_parent is null then return jsonb_build_object('ok', false, 'error', 'child'); end if;
  update public.sik_legacy_students set child_id = p_child, parent_id = v_parent, attached_at = now(), attached_by = 'invite', age_guessed = (age is null)
  where legacy_id = p_legacy and child_id is null
    and not exists (select 1 from public.sik_legacy_students x where x.child_id = p_child);
  if not found then return jsonb_build_object('ok', false, 'error', 'attached') || public.sik_legacy_apply(); end if;
  return jsonb_build_object('ok', true) || public.sik_legacy_apply();
end $$;

-- A parent who shares the phone of an old student's family in @SuperIntellektBot gets the child with its results.
create or replace function public.sik_parents_legacy_attach()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.phone_key is null or coalesce(current_setting('sik.legacy_running', true), '') = '1' then return new; end if;
  if tg_op = 'UPDATE' and old.phone_key is not distinct from new.phone_key then return new; end if;
  if exists (select 1 from public.sik_legacy_students s where s.child_id is null and s.phone_key = right(regexp_replace(new.phone_key, '\D', '', 'g'), 9)) then
    begin
      perform public.sik_legacy_apply();
    exception when others then
      raise warning 'legacy attach skipped: %', sqlerrm;
    end;
  end if;
  return new;
end $$;
drop trigger if exists sik_parents_legacy_attach on public.sik_parents;
create trigger sik_parents_legacy_attach after insert or update of phone_key on public.sik_parents
  for each row execute function public.sik_parents_legacy_attach();

-- A family of the old Tez aytish platform studied in the centre before it came to the bot: nobody's deal (the same
-- rule as for the families in lead_students). Otherwise operator_of_parent is as in 20261130120000.
create or replace function public.operator_of_parent(p_parent bigint, p_at timestamptz)
returns table (operator_id bigint, via text) language plpgsql stable security definer set search_path = '' as $$
declare
  v_key text;
  v_source text;
  v_joined timestamptz;
  v_op bigint;
begin
  select right(regexp_replace(coalesce(p.phone_key, ''), '\D', '', 'g'), 9), p.source, p.created_at into v_key, v_source, v_joined
  from public.sik_parents p where p.telegram_id = p_parent;
  if length(coalesce(v_key, '')) <> 9 then v_key := null; end if;
  if v_source = 'tez_aytish' or exists (select 1 from public.sik_legacy_students l where l.parent_id = p_parent) then
    return;
  end if;
  -- a family that studied in the centre before it came to the bot is nobody's deal
  if v_key is not null and exists (
    select 1 from public.lead_students s join public.custom_records r on r.id = s.record_id
    where s.created_at < coalesce(v_joined, p_at) - interval '14 days'
      and right(regexp_replace(coalesce(r."values"->>'Телефон', ''), '\D', '', 'g'), 9) = v_key) then
    return;
  end if;
  if v_key is not null then
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.released_at is null order by c.taken_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'lead'; return next; return; end if;
    -- the lead became a student while he held it (the tick then closes the claim): the first month is still his deal
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.release_reason = 'student'
      and c.released_at >= p_at - interval '30 days' and c.released_at <= p_at
    order by c.released_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'lead'; return next; return; end if;
  end if;
  if coalesce(v_source, '') ~ '^op[0-9]{5,15}$' then
    v_op := substr(v_source, 3)::bigint;
    if exists (select 1 from public.skript_operatorlar o where o.chat_id = v_op and o.holat = 'faol') then
      operator_id := v_op; via := 'link'; return next; return;
    end if;
  end if;
  if v_key is not null then
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.release_reason = 'archived' and c.last_call_at is not null
      and c.last_call_at >= p_at - interval '30 days' and c.last_call_at <= p_at
    order by c.last_call_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'archive'; return next; return; end if;
  end if;
  return;
end $$;

revoke all on function public.sik_legacy_apply() from public, anon, authenticated;
revoke all on function public.sik_legacy_attach(uuid, uuid) from public, anon, authenticated;
grant execute on function public.sik_legacy_attach(uuid, uuid) to service_role;
revoke all on function public.sik_legacy_import(jsonb) from public, anon, authenticated;
revoke all on function public.sik_parents_legacy_attach() from public, anon, authenticated;
revoke all on function public.operator_of_parent(bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.sik_legacy_apply() to service_role;
grant execute on function public.sik_legacy_import(jsonb) to service_role;

-- Every hour (the old bots keep working): sik-teacher reads the old project and imports what is new. Off switch:
-- sik_settings.legacy_sync = {"off": true}.
select cron.unschedule(jobid) from cron.job where jobname = 'sik-legacy-sync';
select cron.schedule('sik-legacy-sync', '40 * * * *', $$
  select net.http_post(
    url := 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/sik-teacher?legacy=1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-crm-secret', (select qiymat from public.crm_maxfiy where kalit = 'tg_ichki')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
  where not exists (select 1 from public.sik_settings where key = 'legacy_sync' and value->>'off' = 'true');
$$);
