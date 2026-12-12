-- Super Intellekt Kids, 2026-12-12: every tongue twister of the homework said at home gives points, not only the day's
-- best one (parents saw points for one twister of the five). sik_legacy_apply adds 5 + stars for each other passed
-- twister of the day, from 2026-11-30. Before the recount the points and the homework are copied to backup tables.
create table if not exists public.sik_points_backup_20261212 as select * from public.sik_points;
create table if not exists public.sik_dz_backup_20261212 as select * from public.sik_dz;
alter table public.sik_points_backup_20261212 enable row level security;
alter table public.sik_dz_backup_20261212 enable row level security;
revoke all on table public.sik_points_backup_20261212 from anon, authenticated;
revoke all on table public.sik_dz_backup_20261212 from anon, authenticated;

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
  -- every other tongue twister of the homework passed at home that day (2026-12-12): 5 + stars of its best try, as
  -- the day's one gives. The day's own twister (the one in sik_dz) is not counted twice. From 2026-11-30, the day the
  -- students moved here. ref dz:<day>:t<twister>.
  -- A twister that became the day's own one later (a better try moved it into sik_dz) loses its extra row, so it is
  -- not counted twice.
  delete from public.sik_points p using public.sik_dz d
  where p.child_id = d.child_id and p.kind = 'dz' and p.ref = 'dz:' || d.day || ':t' || d.twister_id;
  insert into public.sik_points (child_id, kind, points, note, ref, created_at)
  select x.child_id, 'dz', 5 + x.stars, 'Tez aytish ' || x.stars || '⭐', 'dz:' || x.day || ':t' || x.twister_id, x.at
  from (
    select distinct on (s.child_id, e.day, e.twister_id) s.child_id, e.day, e.twister_id, coalesce(e.stars, 0) as stars, e.at
    from public.sik_legacy_events e join public.sik_legacy_students s on s.legacy_id = e.legacy_id
    where e.kind = 'home' and s.child_id is not null and e.day >= date '2026-11-30' and e.twister_id is not null
      and (coalesce(e.stars, 0) >= 1 or coalesce((e.data->>'passed')::boolean, false))
    order by s.child_id, e.day, e.twister_id, coalesce(e.stars, 0) desc, e.at
  ) x
  join public.sik_dz d on d.child_id = x.child_id and d.day = x.day
  where d.twister_id is distinct from x.twister_id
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

