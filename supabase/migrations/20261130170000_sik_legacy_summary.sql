-- Super Intellekt Kids, 2026-11-30 (owner: «список посмотрел — там не все ученики»): the Tez aytish students whose
-- parent is not in @SuperIntellektBot yet are shown in the lists too, with what they bring. This sums each student's
-- history by the same rules as sik_legacy_apply: welcome 10, «Keldi» 10 a lesson, the best stars of each class tongue
-- twister, homework 5 + the day's best stars (a day counts when an attempt passed or got a star), +20 for every 7 days
-- in a row, «Barakalla» 5. For a waiting student these are the points he gets when he is attached.
create or replace function public.sik_legacy_summary()
returns table (legacy_id uuid, lessons integer, stars integer, home integer, praise integer, points integer)
language sql stable security definer set search_path = '' as $$
  with att as (
    select e.legacy_id, count(distinct e.day)::integer as n from public.sik_legacy_events e where e.kind = 'attend' group by 1
  ), cls as (
    select x.legacy_id, sum(x.best)::integer as n
    from (select e.legacy_id, e.day, e.twister_id, max(e.stars) as best from public.sik_legacy_events e where e.kind = 'lesson' and e.stars is not null group by 1, 2, 3) x
    group by 1
  ), hb as (
    select distinct on (e.legacy_id, e.day) e.legacy_id, e.day, coalesce(e.stars, 0) as stars
    from public.sik_legacy_events e
    where e.kind = 'home' and (coalesce(e.stars, 0) >= 1 or coalesce((e.data->>'passed')::boolean, false))
    order by e.legacy_id, e.day, coalesce(e.stars, 0) desc
  ), hm as (
    select h.legacy_id, count(*)::integer as days, sum(5 + h.stars)::integer as pts from hb h group by 1
  ), runs as (
    select r.legacy_id, count(*) as len
    from (select h.legacy_id, h.day - (row_number() over (partition by h.legacy_id order by h.day))::integer as grp from hb h) r
    group by r.legacy_id, r.grp
  ), stk as (
    select r.legacy_id, (sum(r.len / 7) * 20)::integer as pts from runs r group by 1
  ), pr as (
    select e.legacy_id, count(*)::integer as n from public.sik_legacy_events e where e.kind = 'praise' group by 1
  )
  select s.legacy_id, coalesce(att.n, 0), coalesce(cls.n, 0), coalesce(hm.days, 0), coalesce(pr.n, 0),
    10 + 10 * coalesce(att.n, 0) + coalesce(cls.n, 0) + coalesce(hm.pts, 0) + coalesce(stk.pts, 0) + 5 * coalesce(pr.n, 0)
  from public.sik_legacy_students s
  left join att on att.legacy_id = s.legacy_id
  left join cls on cls.legacy_id = s.legacy_id
  left join hm on hm.legacy_id = s.legacy_id
  left join stk on stk.legacy_id = s.legacy_id
  left join pr on pr.legacy_id = s.legacy_id;
$$;
revoke all on function public.sik_legacy_summary() from public, anon, authenticated;
grant execute on function public.sik_legacy_summary() to service_role;
