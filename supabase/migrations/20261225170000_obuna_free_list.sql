-- «Obuna», who keeps the free time until settings.free_until (owner, 2026-12-25): only the families named in obuna_free;
-- every other student sees the payment window at once, and a month paid now starts now. And, by a switch of its own,
-- the same window for a child who has only signed up (status new): the trial lesson stays one tap away in it.
-- Applying this file changes nothing: free_rule is 'all' and new_window is false until the owner says so.

alter table public.obuna_settings
  add column free_rule text not null default 'all' check (free_rule in ('all', 'listed')),
  add column new_window boolean not null default false;

create table public.obuna_free (
  id bigint generated always as identity primary key,
  child_id uuid unique references public.sik_children(id) on delete cascade,
  legacy_id uuid unique,
  created_at timestamptz not null default now(),
  check (child_id is not null or legacy_id is not null)
);
alter table public.obuna_free enable row level security;
revoke all on public.obuna_free from public, anon, authenticated;
grant all on public.obuna_free to service_role;

-- The end of this person's free time; long ago for one who has none.
create function public.obuna_free_until(p_child uuid, p_legacy uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select case when s.free_rule = 'all' or exists (select 1 from public.obuna_free f where f.child_id = p_child or f.legacy_id = p_legacy)
    then s.free_until else timestamptz '2000-01-01 00:00+05' end
  from public.obuna_settings s where s.id = 1;
$$;

-- A child who has only signed up and has nothing under way: no booked or paid trial, no check that waits for an answer.
create function public.obuna_fresh(p_child uuid, p_now timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sik_children c join public.obuna_settings s on s.id = 1 and s.enabled and s.new_window
    where c.id = p_child and c.status = 'new'
      and not exists (select 1 from public.sik_bookings b where b.child_id = c.id
        and (b.status not in ('expired', 'cancelled', 'pending_payment') or (b.status = 'pending_payment' and coalesce(b.hold_until, p_now + interval '1 day') > p_now)))
      and not exists (select 1 from public.sik_payments y where y.parent_id = c.parent_id and y.status = 'pending'));
$$;

create or replace function public.obuna_open(p_child uuid, p_legacy uuid, p_plan text, p_days integer, p_amount bigint, p_source text,
  p_order bigint, p_by bigint, p_note text, p_now timestamptz default now())
returns bigint language plpgsql security definer set search_path = '' as $$
declare w record; v_start timestamptz; v_end timestamptz; v_id bigint; v_used integer := 0;
begin
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null then raise exception 'obuna_person'; end if;
  perform pg_advisory_xact_lock(7426010, hashtext(coalesce(w.legacy_id, w.child_id)::text));
  if p_order is not null then
    select o.id into v_id from public.obuna_periods o where o.order_id = p_order;
    if v_id is not null then return v_id; end if;
  end if;
  v_start := greatest(p_now, public.obuna_free_until(w.child_id, w.legacy_id), coalesce(public.obuna_until(w.child_id, w.legacy_id), p_now));
  if p_source in ('payme', 'cash', 'card') then
    select coalesce(sum(o.days), 0) into v_used from public.obuna_periods o
    where o.source = 'defer' and o.cancelled_at is null and o.settled_by is null and (o.child_id = w.child_id or o.legacy_id = w.legacy_id);
  end if;
  v_end := public.obuna_day_end(v_start + make_interval(days => greatest(p_days - v_used, 1)));
  insert into public.obuna_periods (child_id, legacy_id, plan, days, amount, starts_at, ends_at, source, order_id, created_by, note, created_at)
  values (w.child_id, w.legacy_id, p_plan, p_days, p_amount, v_start, v_end, p_source, p_order, p_by, left(p_note, 200), p_now)
  returning id into v_id;
  if v_used > 0 then
    update public.obuna_periods o set settled_by = v_id
    where o.source = 'defer' and o.cancelled_at is null and o.settled_by is null and (o.child_id = w.child_id or o.legacy_id = w.legacy_id);
  end if;
  -- the month is paid: a child who had only signed up, or was on a trial, is a student from now on
  update public.sik_children c set status = 'student', access_until = null, updated_at = p_now where c.id = w.child_id and c.status in ('new', 'trial');
  return v_id;
end $$;

create or replace function public.obuna_state(p_child uuid, p_legacy uuid, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; v_until timestamptz; v_free timestamptz; v_phase text; v_def boolean; v_fresh boolean;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if not (w is null) and coalesce(s.enabled, false) and not w.applies then -- "w is not null" would ask every column
    perform public.obuna_catch_up(w.child_id, w.legacy_id); -- a new child whose payment came while a write failed
    select * into w from public.obuna_person(p_child, p_legacy);
  end if;
  v_fresh := not (w is null) and not w.applies and public.obuna_fresh(w.child_id, p_now);
  if w is null or not coalesce(s.enabled, false) or not (w.applies or v_fresh) then return jsonb_build_object('phase', 'off', 'open', true); end if;
  perform public.obuna_catch_up(w.child_id, w.legacy_id);
  v_until := public.obuna_until(w.child_id, w.legacy_id);
  v_free := case when v_fresh then timestamptz '2000-01-01 00:00+05' else public.obuna_free_until(w.child_id, w.legacy_id) end;
  v_phase := case when v_until > p_now then case when v_until - p_now <= make_interval(days => s.warn_days) then 'ending' else 'paid' end
                  when p_now < v_free then 'free' else 'closed' end;
  v_def := exists (select 1 from public.obuna_periods o where o.source = 'defer' and o.cancelled_at is null and o.settled_by is null
    and (o.child_id = w.child_id or o.legacy_id = w.legacy_id));
  if v_def and v_phase in ('paid', 'ending') then v_phase := case when p_now < v_free then 'free' else 'ending' end; end if;
  return jsonb_build_object('phase', v_phase, 'open', v_phase <> 'closed', 'until', v_until, 'free_until', v_free,
    'had', v_until is not null, 'plans', s.plans, 'fresh', v_fresh,
    'defer_days', s.defer_days, 'deferred', v_def, 'operator', s.operator, 'name', w.name, 'now', p_now);
end $$;

create or replace function public.obuna_list(p_now timestamptz default now())
returns jsonb language sql security definer set search_path = '' as $$
  with people as (
    select c.id as child_id, l.legacy_id, c.name, c.parent_id, coalesce(f.phone, l.phone) as phone from public.sik_children c
      left join public.sik_legacy_students l on l.child_id = c.id left join public.sik_parents f on f.telegram_id = c.parent_id where c.status = 'student'
    union all select null, l.legacy_id, l.name, null, l.phone from public.sik_legacy_students l where l.child_id is null and l.active)
  select coalesce(jsonb_agg(jsonb_build_object('child', p.child_id, 'legacy', p.legacy_id, 'name', p.name, 'until', u.t,
    'open', coalesce(u.t > p_now, false) or p_now < u.f,
    'defer_used', public.obuna_deferred(p.parent_id, p.phone), 'deferred', exists (select 1 from public.obuna_periods o where o.source = 'defer'
      and o.cancelled_at is null and o.settled_by is null and (o.child_id = p.child_id or o.legacy_id = p.legacy_id)),
    'last', (select jsonb_build_object('id', o.id, 'source', o.source, 'days', o.days, 'amount', o.amount, 'at', o.created_at) from public.obuna_periods o
      where o.cancelled_at is null and (o.child_id = p.child_id or o.legacy_id = p.legacy_id) order by o.id desc limit 1)) order by u.t nulls first, p.name), '[]'::jsonb)
  from people p cross join lateral (select public.obuna_until(p.child_id, p.legacy_id) as t, public.obuna_free_until(p.child_id, p.legacy_id) as f) u;
$$;

create or replace function public.obuna_order(p_child uuid, p_legacy uuid, p_plan text, p_tg bigint, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; pl jsonb; v_id bigint; v_som bigint; v_days integer;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not (w.applies or public.obuna_fresh(w.child_id, p_now)) then return jsonb_build_object('error', 'child'); end if;
  if not s.enabled or s.merchant_id = '' then return jsonb_build_object('error', 'pay_off'); end if;
  select e into pl from jsonb_array_elements(s.plans) e where e->>'id' = p_plan;
  if pl is null then return jsonb_build_object('error', 'plan'); end if;
  v_som := (pl->>'som')::bigint; v_days := (pl->>'days')::integer;
  perform pg_advisory_xact_lock(7426010, hashtext(coalesce(w.legacy_id, w.child_id)::text));
  select o.id into v_id from public.payme_orders o
  where o.plan = p_plan and o.plan_days = v_days and o.amount_tiyin = v_som * 100 and o.status = 'new'
    and (o.child_id = w.child_id or o.legacy_id = w.legacy_id) and o.created_at > p_now - interval '7 days'
    and not exists (select 1 from public.payme_transactions t where t.order_id = o.id and t.state in (1, 2))
  order by o.id desc limit 1;
  if v_id is null then
    if (select count(*) from public.payme_orders o where o.plan is not null and (o.child_id = w.child_id or o.legacy_id = w.legacy_id)
        and o.created_at > p_now - interval '1 day') >= 20 then return jsonb_build_object('error', 'tries'); end if;
    insert into public.payme_orders (kind, amount_tiyin, status, title, package_code, parent_name, parent_phone, child_name, child_age,
      telegram_user_id, child_id, legacy_id, plan, plan_days, created_at)
    values ('monthly', v_som * 100, 'new', format('Super Intellekt Kids kursi: %s kun', v_days), '1236095', left(w.parent_name, 160), w.phone,
      left(w.name, 160), w.age, p_tg, w.child_id, w.legacy_id, p_plan, v_days, p_now)
    returning id into v_id;
  end if;
  return jsonb_build_object('order', v_id, 'som', v_som, 'days', v_days, 'merchant', s.merchant_id);
end $$;

do $$ declare f text; begin
  foreach f in array array['obuna_free_until(uuid,uuid)', 'obuna_fresh(uuid,timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
