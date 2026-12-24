-- Super Intellekt Kids, 2026-12-24: the results of the video lessons («Darslik» in the Mini App of @SuperIntellektBot).
-- Before this day a watched film and the percent of its test stayed on the parent's phone and in his Telegram cloud.
-- sik-lite (/api/video) writes them here, the CRM section «Видеоуроки» reads them through crm_video_report().

create table if not exists public.sik_video_results (
  id bigint generated always as identity primary key,
  telegram_id bigint not null,             -- who opened the app; not a key to sik_parents: a guest has no row there
  child_id uuid references public.sik_children(id) on delete cascade, -- null: there was no child in the app then
  lesson integer not null check (lesson between 1 and 200),
  watched boolean not null default false,
  watched_at timestamptz,                  -- the first film finished while the server was listening
  watches integer not null default 0,
  tries integer not null default 0,        -- tests finished while the server was listening
  best_pct integer check (best_pct between 0 and 100),
  best_at timestamptz,                     -- null with a best_pct: the percent came from the phone, the day is unknown
  last_pct integer check (last_pct between 0 and 100),
  last_at timestamptz,
  phone_at timestamptz,                    -- when the progress kept on the phone was last taken in
  tg_name text,
  username text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists sik_video_results_who
  on public.sik_video_results (telegram_id, coalesce(child_id, '00000000-0000-0000-0000-000000000000'::uuid), lesson);
create index if not exists sik_video_results_child on public.sik_video_results (child_id);
alter table public.sik_video_results enable row level security;
revoke all on table public.sik_video_results from public, anon, authenticated;
grant all on table public.sik_video_results to service_role;

-- One event: 'watch' (the film is over), 'test' (a finished test) or 'sync' (what the phone remembers, no day known).
-- A sync only adds what is missing, so sending it again changes nothing.
create or replace function public.sik_video_put(
  p_tg bigint, p_child uuid, p_lesson integer, p_kind text, p_pct integer default null, p_name text default null, p_username text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_pct integer := least(100, greatest(0, p_pct));
begin
  if p_kind not in ('watch', 'test', 'sync') or (p_kind = 'test' and v_pct is null) then raise exception 'bad_event'; end if;
  if p_kind = 'sync' and v_pct = 0 then v_pct := null; end if; -- on the phone 0 means «no test yet» as well
  insert into public.sik_video_results as r
    (telegram_id, child_id, lesson, watched, watched_at, watches, tries, best_pct, best_at, last_pct, last_at, phone_at, tg_name, username)
  values (p_tg, p_child, p_lesson, true,
    case when p_kind = 'watch' then now() end, case when p_kind = 'watch' then 1 else 0 end,
    case when p_kind = 'test' then 1 else 0 end,
    case when p_kind <> 'watch' then v_pct end, case when p_kind = 'test' then now() end,
    case when p_kind = 'test' then v_pct end, case when p_kind = 'test' then now() end,
    case when p_kind = 'sync' then now() end, left(p_name, 80), left(p_username, 64))
  on conflict (telegram_id, (coalesce(child_id, '00000000-0000-0000-0000-000000000000'::uuid)), lesson) do update set
    watched = true,
    watched_at = coalesce(r.watched_at, excluded.watched_at),
    watches = r.watches + excluded.watches,
    tries = r.tries + excluded.tries,
    best_at = case when excluded.best_pct > coalesce(r.best_pct, -1) then excluded.best_at else r.best_at end,
    best_pct = greatest(r.best_pct, excluded.best_pct),
    last_pct = coalesce(excluded.last_pct, r.last_pct),
    last_at = coalesce(excluded.last_at, r.last_at),
    phone_at = coalesce(excluded.phone_at, r.phone_at),
    tg_name = coalesce(excluded.tg_name, r.tg_name),
    username = coalesce(excluded.username, r.username),
    updated_at = now()
  where p_kind <> 'sync' or excluded.best_pct > coalesce(r.best_pct, -1);
  return found;
end $$;
revoke all on function public.sik_video_put(bigint, uuid, integer, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.sik_video_put(bigint, uuid, integer, text, integer, text, text) to service_role;

-- The CRM section «Видеоуроки»: every child of the parents' bot who has not left, the Tez aytish pupils whose parents
-- have not opened the bot, and the phones without a child. A result saved before the child was entered belongs to the
-- only child of that parent; with several children nobody knows whose it is, so it stays with the parent.
create or replace function public.crm_video_report()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.crm_can_manage('students') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  return (
    with kids as (
      select c.id, c.parent_id, c.name, c.age, c.status, c.created_at,
             nullif(trim(coalesce(p.parent_name, p.tg_name, '')), '') as parent, p.phone, p.username,
             (select l.group_name from public.sik_legacy_students l where l.child_id = c.id and l.active order by l.synced_at desc limit 1) as grp
        from public.sik_children c join public.sik_parents p on p.telegram_id = c.parent_id
       where c.status <> 'left'
    ), only_child as (
      select parent_id, (array_agg(id))[1] as id from kids group by parent_id having count(*) = 1
    ), res as (
      select coalesce(r.child_id, o.id) as child, r.*
        from public.sik_video_results r left join only_child o on r.child_id is null and o.parent_id = r.telegram_id
    ), per_child as (
      select child, lesson, bool_or(watched) as watched, min(watched_at) as watched_at, sum(tries) as tries, max(best_pct) as best_pct,
             (array_agg(best_at order by best_pct desc nulls last, best_at nulls last))[1] as best_at,
             (array_agg(last_pct order by last_at desc nulls last))[1] as last_pct, max(last_at) as last_at, max(phone_at) as phone_at
        from res where child is not null group by child, lesson
    ), done as (
      select child, jsonb_object_agg(lesson::text, jsonb_build_object('watched', watched, 'watched_at', watched_at, 'tries', tries,
             'best_pct', best_pct, 'best_at', best_at, 'last_pct', last_pct, 'last_at', last_at, 'phone_at', phone_at)) as r
        from per_child group by child
    )
    select jsonb_build_object('ok', true, 'pass', 80, 'now', now(),
      'lessons', (select jsonb_agg(n order by n) from (select 1 as n union select distinct lesson from public.sik_video_results) x),
      'kids', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'age', k.age, 'status', k.status, 'group', k.grp,
          'parent', k.parent, 'phone', k.phone, 'username', k.username, 'r', coalesce(d.r, '{}'::jsonb)) order by lower(k.name), k.id)
        from kids k left join done d on d.child = k.id), '[]'::jsonb),
      'unlinked', coalesce((select jsonb_agg(jsonb_build_object('name', l.name, 'age', l.age, 'phone', l.phone, 'group', l.group_name) order by lower(l.name), l.legacy_id)
        from public.sik_legacy_students l where l.active and l.child_id is null), '[]'::jsonb),
      'guests', coalesce((select jsonb_agg(g.j order by g.at desc) from (
        select jsonb_build_object('name', coalesce(nullif(trim(coalesce(max(p.parent_name), max(p.tg_name), max(r.tg_name), '')), ''), 'Telegram'),
                 'username', max(r.username), 'phone', max(p.phone),
                 'staff', exists (select 1 from public.sik_staff s where s.telegram_id = r.telegram_id and s.status = 'active')
                       or exists (select 1 from public.tg_chatlar t where t.chat_id::text = r.telegram_id::text and t.rol = 'owner'),
                 'several', exists (select 1 from kids k where k.parent_id = r.telegram_id),
                 'r', jsonb_object_agg(r.lesson::text, jsonb_build_object('watched', r.watched, 'watched_at', r.watched_at, 'tries', r.tries,
                      'best_pct', r.best_pct, 'best_at', r.best_at, 'last_pct', r.last_pct, 'last_at', r.last_at, 'phone_at', r.phone_at))) as j,
               max(r.updated_at) as at
          from res r left join public.sik_parents p on p.telegram_id = r.telegram_id
         where r.child is null group by r.telegram_id) g), '[]'::jsonb))
  );
end $$;
revoke all on function public.crm_video_report() from public, anon;
grant execute on function public.crm_video_report() to authenticated, service_role;
