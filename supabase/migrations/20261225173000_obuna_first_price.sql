-- «Obuna», the first month of a family that is new to the course costs less until a date (owner, 2026-12-25: 300 000 until
-- December 31, as his advertisement promises); then the usual price by itself. New = public.obuna_fresh: signed up, no
-- trial booked or paid, no student in the family. The price is decided here, once per child: a paid month makes the child
-- a student. An unpaid order at the lower price cannot be paid after the date.
-- Applying this file changes nothing: first_som is 0 until the owner's price is written.

alter table public.obuna_settings
  add column first_som bigint not null default 0 check (first_som = 0 or first_som between 1000 and 10000000),
  add column first_until timestamptz not null default '2027-01-01 00:00+05'; -- the end of December 31 in Tashkent
alter table public.payme_orders add column valid_until timestamptz; -- empty: the order does not run out

-- The plans this child is shown. A lowered plan also carries then (the usual price) and to (the moment it ends).
create function public.obuna_plans(p_child uuid, p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when s.first_som > 0 and p_now < s.first_until and public.obuna_fresh(p_child, p_now)
    then (select jsonb_agg(case when x.n = 1 then x.e || jsonb_build_object('som', s.first_som, 'then', x.e->'som', 'to', s.first_until) else x.e end order by x.n)
          from jsonb_array_elements(s.plans) with ordinality x(e, n))
    else s.plans end
  from public.obuna_settings s where s.id = 1;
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
  -- the lower first price is taken once: the child's other unpaid orders at it are closed
  update public.payme_orders o set status = 'cancelled', cancelled_at = p_now
  where o.valid_until is not null and o.status = 'new' and o.id is distinct from p_order and (o.child_id = w.child_id or o.legacy_id = w.legacy_id)
    and not exists (select 1 from public.payme_transactions t where t.order_id = o.id and t.state in (1, 2));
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
    'had', v_until is not null, 'plans', public.obuna_plans(w.child_id, p_now), 'fresh', v_fresh,
    'defer_days', s.defer_days, 'deferred', v_def, 'operator', s.operator, 'name', w.name, 'now', p_now);
end $$;

create or replace function public.obuna_order(p_child uuid, p_legacy uuid, p_plan text, p_tg bigint, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; pl jsonb; v_id bigint; v_som bigint; v_days integer; v_to timestamptz;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not (w.applies or public.obuna_fresh(w.child_id, p_now)) then return jsonb_build_object('error', 'child'); end if;
  if not s.enabled or s.merchant_id = '' then return jsonb_build_object('error', 'pay_off'); end if;
  select e into pl from jsonb_array_elements(public.obuna_plans(w.child_id, p_now)) e where e->>'id' = p_plan;
  if pl is null then return jsonb_build_object('error', 'plan'); end if;
  v_som := (pl->>'som')::bigint; v_days := (pl->>'days')::integer; v_to := (pl->>'to')::timestamptz;
  perform pg_advisory_xact_lock(7426010, hashtext(coalesce(w.legacy_id, w.child_id)::text));
  select o.id into v_id from public.payme_orders o
  where o.plan = p_plan and o.plan_days = v_days and o.amount_tiyin = v_som * 100 and o.status = 'new' and o.valid_until is not distinct from v_to
    and (o.child_id = w.child_id or o.legacy_id = w.legacy_id) and o.created_at > p_now - interval '7 days'
    and not exists (select 1 from public.payme_transactions t where t.order_id = o.id and t.state in (1, 2))
  order by o.id desc limit 1;
  if v_id is null then
    if (select count(*) from public.payme_orders o where o.plan is not null and (o.child_id = w.child_id or o.legacy_id = w.legacy_id)
        and o.created_at > p_now - interval '1 day') >= 20 then return jsonb_build_object('error', 'tries'); end if;
    insert into public.payme_orders (kind, amount_tiyin, status, title, package_code, parent_name, parent_phone, child_name, child_age,
      telegram_user_id, child_id, legacy_id, plan, plan_days, created_at, valid_until)
    values ('monthly', v_som * 100, 'new', format('Super Intellekt Kids kursi: %s kun', v_days), '1236095', left(w.parent_name, 160), w.phone,
      left(w.name, 160), w.age, p_tg, w.child_id, w.legacy_id, p_plan, v_days, p_now, v_to)
    returning id into v_id;
  end if;
  return jsonb_build_object('order', v_id, 'som', v_som, 'days', v_days, 'merchant', s.merchant_id);
end $$;

-- Payme starts a payment by adding a transaction: refused for an order that has run out, whatever the clock job did.
create function public.payme_order_in_time()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.payme_orders o where o.id = new.order_id and o.valid_until <= now()) then raise exception 'order_ran_out'; end if;
  return new;
end $$;
create trigger payme_transactions_in_time before insert on public.payme_transactions for each row execute function public.payme_order_in_time();

-- Closes the orders that have run out, so that Payme says so before a card is asked for.
create function public.payme_orders_run_out(p_now timestamptz default now())
returns integer language sql security definer set search_path = '' as $$
  with x as (update public.payme_orders o set status = 'cancelled', cancelled_at = p_now where o.status = 'new' and o.valid_until <= p_now
    and not exists (select 1 from public.payme_transactions t where t.order_id = o.id and t.state in (1, 2)) returning 1)
  select count(*)::integer from x;
$$;

do $$ declare f text; begin
  foreach f in array array['obuna_plans(uuid,timestamptz)', 'payme_order_in_time()', 'payme_orders_run_out(timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then -- 00:00 to 04:30 on January 1 in Tashkent
    perform cron.schedule('payme-orders-run-out', '0,30 19-23 31 12 *', 'select public.payme_orders_run_out()');
  end if;
end $$;
