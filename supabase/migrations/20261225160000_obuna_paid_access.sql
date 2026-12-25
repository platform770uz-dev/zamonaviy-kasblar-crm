-- «Obuna»: paid access to the bots @SuperIntellektBot and @kidscast_bot (owner, 2026-12-25).
-- Until settings.free_until every student uses the bots as before. After it a student without a paid period sees only
-- the payment window. One payment opens the child in both bots: a period belongs to the person, who may be known here
-- as sik_children.id, as sik_legacy_students.legacy_id (Tez aytish), or as both.
-- Nothing is enforced while obuna_settings.enabled is false, so this file may be applied before the switch.
-- The order goes through the existing Payme cash register (function payme-merchant, table payme_orders); when Payme
-- confirms the payment, the trigger below opens the period. payme-merchant itself is not changed.

create table public.obuna_settings (
  id smallint primary key default 1 check (id = 1),
  enabled boolean not null default false,
  free_until timestamptz not null default '2027-01-06 00:00+05', -- the end of January 5 in Tashkent
  warn_days integer not null default 3 check (warn_days between 0 and 15),
  plans jsonb not null default '[{"id":"oy","days":30,"som":600000}]', -- what every family sees at once
  operator text not null default '' check (operator ~ '^[A-Za-z0-9_]{0,32}$'), -- Telegram username behind «Operatorga yozish»; '' hides the button
  defer_days integer not null default 5 check (defer_days between 1 and 15), -- the operator's deferral: once per family, then the full price
  merchant_id text not null default '' check (merchant_id ~ '^[0-9a-f]{0,24}$'), -- public: it stands in every payment link
  updated_at timestamptz not null default now()
);
insert into public.obuna_settings default values;

create table public.obuna_periods (
  id bigint generated always as identity primary key,
  child_id uuid references public.sik_children(id) on delete set null,
  legacy_id uuid,
  plan text not null,
  days integer not null check (days between 1 and 400),
  amount bigint not null default 0,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  source text not null check (source in ('payme', 'cash', 'card', 'gift', 'defer')),
  order_id bigint unique references public.payme_orders(id),
  created_by bigint,
  family_parent bigint, -- who used the family's one deferral (source 'defer')
  family_phone text,
  settled_by bigint, -- the paid period that has counted this deferral's days in
  note text,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  check (ends_at > starts_at),
  check (child_id is not null or legacy_id is not null or cancelled_at is not null or note is not null)
);
create index obuna_periods_child on public.obuna_periods (child_id) where cancelled_at is null;
create index obuna_periods_legacy on public.obuna_periods (legacy_id) where cancelled_at is null;

alter table public.payme_orders
  add column child_id uuid,
  add column legacy_id uuid,
  add column plan text,
  add column plan_days integer,
  add column receipt_id uuid references public.kv_receipts(id); -- so that the money report counts the payment once
create index payme_orders_plan on public.payme_orders (child_id, legacy_id) where plan is not null;

alter table public.obuna_settings enable row level security;
alter table public.obuna_periods enable row level security;
revoke all on public.obuna_settings, public.obuna_periods from public, anon, authenticated;
grant all on public.obuna_settings, public.obuna_periods to service_role;

-- Who the person is. applies = a student of the course; guests and trial children keep their own rules.
create function public.obuna_person(p_child uuid, p_legacy uuid)
returns table (child_id uuid, legacy_id uuid, name text, age integer, parent_id bigint, parent_name text, phone text, applies boolean)
language sql stable security definer set search_path = '' as $$
  with l as (
    select s.* from public.sik_legacy_students s
    where (p_legacy is not null and s.legacy_id = p_legacy) or (p_child is not null and s.child_id = p_child)
    limit 1
  ), c as (
    select k.* from public.sik_children k where k.id = coalesce(p_child, (select l.child_id from l))
  )
  select c.id, l.legacy_id, coalesce(c.name, l.name), coalesce(c.age, l.age), c.parent_id, p.parent_name, coalesce(p.phone, l.phone),
         case when c.id is not null then c.status = 'student' else coalesce(l.active, false) end
  from (select 1) one left join l on true left join c on true
  left join public.sik_parents p on p.telegram_id = c.parent_id
  where c.id is not null or l.legacy_id is not null;
$$;

create function public.obuna_until(p_child uuid, p_legacy uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select max(o.ends_at) from public.obuna_periods o
  where o.cancelled_at is null and (o.child_id = p_child or o.legacy_id = p_legacy);
$$;

create function public.obuna_phone(p text) returns text language sql immutable set search_path = '' as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '\D', '', 'g'), 9), '');
$$;

-- The deferral a family has had. A deferral that the owner took back does not count.
create function public.obuna_deferred(p_parent bigint, p_phone text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.obuna_periods o where o.source = 'defer' and o.cancelled_at is null
    and (o.family_parent = p_parent or o.family_phone = public.obuna_phone(p_phone)));
$$;

-- The midnight in Tashkent that ends the day of the given moment (a midnight stays as it is).
create function public.obuna_day_end(p_at timestamptz)
returns timestamptz language sql immutable set search_path = '' as $$
  select date_trunc('day', (p_at at time zone 'Asia/Tashkent') + interval '1 day' - interval '1 microsecond') at time zone 'Asia/Tashkent';
$$;

-- Opens a period: it starts when the free time or the period already paid is over, so paying early loses nothing,
-- and it ends at midnight in Tashkent, so the last day is a whole day. The days of a deferral are part of the month that
-- is paid after it, so waiting gives nothing for free.
create function public.obuna_open(p_child uuid, p_legacy uuid, p_plan text, p_days integer, p_amount bigint, p_source text,
  p_order bigint, p_by bigint, p_note text, p_now timestamptz default now())
returns bigint language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; v_start timestamptz; v_end timestamptz; v_id bigint; v_used integer := 0;
begin
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null then raise exception 'obuna_person'; end if;
  perform pg_advisory_xact_lock(7426010, hashtext(coalesce(w.legacy_id, w.child_id)::text));
  if p_order is not null then
    select o.id into v_id from public.obuna_periods o where o.order_id = p_order;
    if v_id is not null then return v_id; end if;
  end if;
  select * into s from public.obuna_settings where id = 1;
  v_start := greatest(p_now, s.free_until, coalesce(public.obuna_until(w.child_id, w.legacy_id), p_now));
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
  return v_id;
end $$;

-- Takes a period back (a refund, or a wrong tap). Periods paid after it move earlier by the time that was not used.
create function public.obuna_cancel(p_period bigint, p_now timestamptz default now())
returns boolean language plpgsql security definer set search_path = '' as $$
declare o public.obuna_periods; v_unused interval;
begin
  select * into o from public.obuna_periods where id = p_period;
  if o.id is null then return false; end if;
  perform pg_advisory_xact_lock(7426010, hashtext(coalesce(o.legacy_id, o.child_id)::text));
  select * into o from public.obuna_periods where id = p_period for update;
  if o.cancelled_at is not null then return false; end if;
  v_unused := greatest(o.ends_at - greatest(o.starts_at, p_now), interval '0');
  update public.obuna_periods set cancelled_at = p_now where id = o.id;
  update public.obuna_periods set settled_by = null where settled_by = o.id;
  update public.obuna_periods x set starts_at = x.starts_at - v_unused, ends_at = public.obuna_day_end(x.ends_at - v_unused)
  where x.cancelled_at is null and x.starts_at >= o.ends_at and (x.child_id = o.child_id or x.legacy_id = o.legacy_id);
  return true;
end $$;

-- The operator's deferral: opens every child of the family who is not paid for, at once and for free, once per family.
create function public.obuna_defer(p_child uuid, p_legacy uuid, p_by bigint, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; k record; s public.obuna_settings; v_id bigint; v_n integer := 0; v_until timestamptz;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not w.applies then return jsonb_build_object('error', 'child'); end if;
  perform pg_advisory_xact_lock(7426011, hashtext(coalesce(public.obuna_phone(w.phone), w.parent_id::text, w.legacy_id::text)));
  if public.obuna_deferred(w.parent_id, w.phone) then return jsonb_build_object('error', 'defer_used'); end if;
  for k in
    select c.id as child_id, l.legacy_id from public.sik_children c left join public.sik_legacy_students l on l.child_id = c.id
      where c.status = 'student' and (c.id = w.child_id or c.parent_id = w.parent_id)
    union
    select l.child_id, l.legacy_id from public.sik_legacy_students l
      where l.active and l.child_id is null and (l.legacy_id = w.legacy_id or public.obuna_phone(l.phone) = public.obuna_phone(w.phone))
  loop
    v_until := public.obuna_until(k.child_id, k.legacy_id);
    continue when v_until - p_now > make_interval(days => s.warn_days);
    v_id := public.obuna_open(k.child_id, k.legacy_id, 'muhlat', s.defer_days, 0, 'defer', null, p_by, null, p_now);
    update public.obuna_periods set family_parent = w.parent_id, family_phone = public.obuna_phone(w.phone) where id = v_id;
    v_n := v_n + 1;
  end loop;
  return case when v_n = 0 then jsonb_build_object('error', 'paid') else jsonb_build_object('opened', v_n) end;
end $$;

-- A paid order whose period is missing (the money came, a write failed): opened on the next look at the child.
create function public.obuna_catch_up(p_child uuid, p_legacy uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in
    select o.* from public.payme_orders o
    where o.plan is not null and (o.child_id = p_child or o.legacy_id = p_legacy) and o.status in ('new', 'paid')
      and exists (select 1 from public.payme_transactions t where t.order_id = o.id and t.state = 2)
      and not exists (select 1 from public.obuna_periods x where x.order_id = o.id)
  loop
    if r.status = 'new' then update public.payme_orders set status = 'paid', paid_at = now() where id = r.id and status = 'new'; -- the trigger opens it
    else perform public.obuna_open(r.child_id, r.legacy_id, r.plan, r.plan_days, r.amount_tiyin / 100, 'payme', r.id, r.telegram_user_id, null);
    end if;
  end loop;
end $$;

-- What the bots ask before every screen. phase: off (no rule for this child), free (until January 5), paid,
-- ending (the last warn_days days), closed.
create function public.obuna_state(p_child uuid, p_legacy uuid, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; v_until timestamptz; v_phase text; v_def boolean;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not coalesce(s.enabled, false) or not w.applies then return jsonb_build_object('phase', 'off', 'open', true); end if;
  perform public.obuna_catch_up(w.child_id, w.legacy_id);
  v_until := public.obuna_until(w.child_id, w.legacy_id);
  v_phase := case when v_until > p_now then case when v_until - p_now <= make_interval(days => s.warn_days) then 'ending' else 'paid' end
                  when p_now < s.free_until then 'free' else 'closed' end;
  v_def := exists (select 1 from public.obuna_periods o where o.source = 'defer' and o.cancelled_at is null and o.settled_by is null
    and (o.child_id = w.child_id or o.legacy_id = w.legacy_id));
  if v_def and v_phase in ('paid', 'ending') then v_phase := case when p_now < s.free_until then 'free' else 'ending' end; end if;
  return jsonb_build_object('phase', v_phase, 'open', v_phase <> 'closed', 'until', v_until, 'free_until', s.free_until,
    'had', v_until is not null, 'plans', s.plans,
    'defer_days', s.defer_days, 'deferred', v_def, 'operator', s.operator, 'name', w.name, 'now', p_now);
end $$;

create function public.obuna_states(p_children uuid[], p_legacy uuid[], p_now timestamptz default now())
returns jsonb language sql security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(q.id, q.st), '{}'::jsonb) from (
    select x::text as id, public.obuna_state(x, null, p_now) as st from unnest(coalesce(p_children, '{}')) x
    union all select x::text, public.obuna_state(null, x, p_now) from unnest(coalesce(p_legacy, '{}')) x) q;
$$;

-- An order for the payment link. An unpaid order of the same child, plan and price is used again unless Payme is
-- already busy with it (a payment begun and left holds an order for 12 hours); at most 20 new orders a day per child.
create function public.obuna_order(p_child uuid, p_legacy uuid, p_plan text, p_tg bigint, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; pl jsonb; v_id bigint; v_som bigint; v_days integer;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not w.applies then return jsonb_build_object('error', 'child'); end if;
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

-- Payme confirmed or returned the money (payme-merchant changes the order's status). Opening the child must never
-- break Payme's call, so a failure is only logged and obuna_catch_up repeats it. The books: a receipt in Kvitansiya
-- («Payme»), and in the family's so'm ledger the payment and the month it pays for, so the balance stays as it was
-- and the teacher's share is counted by the existing trigger.
create function public.payme_orders_obuna()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_id bigint; r record; v_som bigint := new.amount_tiyin / 100; v_parent bigint; v_until timestamptz; v_note text;
begin
  if new.plan is null or new.status = old.status then return new; end if;
  if new.status = 'paid' then
    begin
      v_id := public.obuna_open(new.child_id, new.legacy_id, new.plan, new.plan_days, v_som, 'payme', new.id, new.telegram_user_id, null, coalesce(new.paid_at, now()));
    exception when others then raise warning 'obuna open % failed: %', new.id, sqlerrm; return new; end;
    begin
      v_note := format('Super Intellekt Kids: %s kun', new.plan_days);
      select * into r from public.sik_kv_receipt(case when char_length(btrim(coalesce(new.parent_name, ''))) >= 2 then new.parent_name else 'Ota-ona' end,
        case when char_length(btrim(coalesce(new.child_name, ''))) >= 2 then new.child_name else 'Farzand' end,
        case when char_length(coalesce(new.parent_phone, '')) between 7 and 30 then new.parent_phone end, 'Boshqa', v_note, v_som, 'Payme', new.paid_at);
      update public.payme_orders set receipt_id = r.receipt_id where id = new.id;
      select c.parent_id into v_parent from public.sik_children c where c.id = new.child_id;
      if v_parent is not null then
        insert into public.sik_money (parent_id, child_id, kind, amount, note, ref, receipt_id)
        values (v_parent, null, 'payment', v_som, 'Payme orqali to‘lov', 'payme:' || new.id, r.receipt_id) on conflict (ref) do nothing;
        insert into public.sik_money (parent_id, child_id, kind, amount, note, ref)
        values (v_parent, new.child_id, 'month', -v_som, v_note, 'obuna:' || new.id) on conflict (ref) do nothing;
        select o.ends_at into v_until from public.obuna_periods o where o.id = v_id;
        insert into public.sik_notices (parent_id, child_id, kind, title, body)
        values (v_parent, new.child_id, 'payment', 'To‘lov qabul qilindi',
          format('%s: %s gacha ochiq (shu kun ham kiradi)', new.child_name, to_char((v_until - interval '1 second') at time zone 'Asia/Tashkent', 'DD.MM.YYYY')));
      end if;
    exception when others then raise warning 'obuna books % failed: %', new.id, sqlerrm; end;
  elsif new.status = 'refunded' then
    begin
      perform public.obuna_cancel(o.id) from public.obuna_periods o where o.order_id = new.id;
      select c.parent_id into v_parent from public.sik_children c where c.id = new.child_id;
      if v_parent is not null and exists (select 1 from public.sik_money m where m.ref = 'payme:' || new.id) then
        insert into public.sik_money (parent_id, child_id, kind, amount, note, ref) values
          (v_parent, null, 'refund', -v_som, 'Payme: pul qaytarildi', 'payme-back:' || new.id),
          (v_parent, new.child_id, 'adjust', v_som, 'Bekor qilingan to‘lov', 'obuna-back:' || new.id) on conflict (ref) do nothing;
      end if;
    exception when others then raise warning 'obuna refund % failed: %', new.id, sqlerrm; end;
  end if;
  return new;
end $$;
create trigger payme_orders_obuna after update of status on public.payme_orders for each row execute function public.payme_orders_obuna();

-- Staff: every student with the day paid up to, and opening by hand for money taken in cash or on the card.
create function public.obuna_list(p_now timestamptz default now())
returns jsonb language sql security definer set search_path = '' as $$
  with people as (
    select c.id as child_id, l.legacy_id, c.name, c.parent_id, coalesce(f.phone, l.phone) as phone from public.sik_children c
      left join public.sik_legacy_students l on l.child_id = c.id left join public.sik_parents f on f.telegram_id = c.parent_id where c.status = 'student'
    union all select null, l.legacy_id, l.name, null, l.phone from public.sik_legacy_students l where l.child_id is null and l.active)
  select coalesce(jsonb_agg(jsonb_build_object('child', p.child_id, 'legacy', p.legacy_id, 'name', p.name, 'until', u.t,
    'open', coalesce(u.t > p_now, false) or p_now < s.free_until,
    'defer_used', public.obuna_deferred(p.parent_id, p.phone), 'deferred', exists (select 1 from public.obuna_periods o where o.source = 'defer'
      and o.cancelled_at is null and o.settled_by is null and (o.child_id = p.child_id or o.legacy_id = p.legacy_id)),
    'last', (select jsonb_build_object('id', o.id, 'source', o.source, 'days', o.days, 'amount', o.amount, 'at', o.created_at) from public.obuna_periods o
      where o.cancelled_at is null and (o.child_id = p.child_id or o.legacy_id = p.legacy_id) order by o.id desc limit 1)) order by u.t nulls first, p.name), '[]'::jsonb)
  from people p cross join public.obuna_settings s cross join lateral (select public.obuna_until(p.child_id, p.legacy_id) as t) u;
$$;

do $$ declare f text; begin
  foreach f in array array['obuna_day_end(timestamptz)', 'obuna_person(uuid,uuid)', 'obuna_until(uuid,uuid)', 'obuna_open(uuid,uuid,text,integer,bigint,text,bigint,bigint,text,timestamptz)',
    'obuna_cancel(bigint,timestamptz)', 'obuna_catch_up(uuid,uuid)', 'obuna_state(uuid,uuid,timestamptz)', 'obuna_states(uuid[],uuid[],timestamptz)',
    'obuna_order(uuid,uuid,text,bigint,timestamptz)', 'payme_orders_obuna()', 'obuna_list(timestamptz)',
    'obuna_phone(text)', 'obuna_deferred(bigint,text)', 'obuna_defer(uuid,uuid,bigint,timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
