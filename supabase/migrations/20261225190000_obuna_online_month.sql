-- «Onlayn oy» (owner, 2026-12-25): a family that is new to the course sees one offer, 99 000 so'm: a month of the Mini
-- App (films, tongue twisters, the IQ test) and one demo lesson at the centre. It is paid in the same Payme window.
-- The money waits on the family's balance like a trial paid before its day (sik-lite, useBalance): the demo lesson is
-- booked from it, and after the lesson it counts toward the first month of the course as before.
-- Who sees it: public.obuna_fresh only (status new, no booking, no student in the family). Students, families with a
-- booked or paid trial and Tez aytish are not touched.
-- Applying this file changes nothing: start_som is 0 until the owner says so. Off again: update obuna_settings set start_som = 0.

alter table public.obuna_settings
  add column start_som bigint not null default 0 check (start_som = 0 or start_som between 1000 and 10000000),
  add column start_days integer not null default 30 check (start_days between 1 and 90),
  add column start_free boolean not null default false; -- the small link to the free first film under the payment
alter table public.sik_children add column online_until timestamptz; -- the end of the paid online month

-- The one plan of a new family; null when the offer is off. A friend's invitation lowers it as it lowers the trial.
create function public.obuna_start_plan(p_child uuid, p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', 'start', 'days', s.start_days, 'start', true, 'som', greatest(1000, s.start_som - case when p.referred_by is null then 0
    else coalesce((select (x.value->>'friend_discount')::bigint from public.sik_settings x where x.key = 'referral'), 20000) end))
  from public.obuna_settings s join public.sik_children c on c.id = p_child join public.sik_parents p on p.telegram_id = c.parent_id
  where s.id = 1 and s.start_som > 0 and public.obuna_fresh(p_child, p_now);
$$;

create or replace function public.obuna_plans(p_child uuid, p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.obuna_settings; v_usual jsonb; v_som bigint; v_then jsonb; v_to timestamptz; v_held bigint := 0; v_until timestamptz; v_price bigint; v_start jsonb; v_online boolean;
begin
  select * into s from public.obuna_settings where id = 1;
  if s.start_som > 0 and p_child is not null then
    v_start := public.obuna_start_plan(p_child, p_now);
    if v_start is not null then return jsonb_build_array(v_start); end if;
  end if;
  if not (s.first_som > 0 and p_now < s.first_until) or p_child is null then return s.plans; end if;
  v_usual := s.plans->0->'som'; v_som := s.first_som; v_then := v_usual; v_to := s.first_until;
  if not public.obuna_fresh(p_child, p_now) then
    -- a student after a paid trial, or after an online month without a demo lesson, whose first month is not paid yet
    v_online := exists (select 1 from public.sik_children c where c.id = p_child and c.online_until is not null)
      and not exists (select 1 from public.sik_bookings b where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted'));
    if not exists (select 1 from public.sik_children c where c.id = p_child and c.status = 'student')
      or not (v_online or exists (select 1 from public.sik_bookings b where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0))
      or exists (select 1 from public.obuna_periods o where o.child_id = p_child and o.cancelled_at is null and o.source <> 'defer')
      or exists (select 1 from public.sik_money m where m.child_id = p_child and m.kind = 'month' and not exists (
        select 1 from public.sik_money x where x.ref = replace(m.ref, 'obuna:', 'obuna-back:') and x.ref <> m.ref)) then return s.plans; end if;
    if v_online then v_held := s.start_som; v_until := s.first_until;
    else
      select b.paid_amount, b.credit_until into v_held, v_until from public.sik_bookings b
      where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0 and b.credit_until > p_now
        and not exists (select 1 from public.sik_money m where m.ref = 'trial:' || b.id) order by b.credit_until desc limit 1;
    end if;
    if coalesce(v_held, 0) = 0 then v_held := 0;
    else
      select (x.value->>'price')::bigint into v_price from public.sik_settings x where x.key = 'prices';
      v_som := greatest(v_som - coalesce(v_price, 99000), 1000);
      if v_until < s.first_until then v_to := v_until; v_then := to_jsonb(s.first_som); end if;
    end if;
  end if;
  return (select jsonb_agg(case when x.n = 1 then x.e || jsonb_build_object('som', v_som, 'then', v_then, 'to', v_to)
      || case when v_held > 0 then jsonb_build_object('held', v_held) else '{}'::jsonb end else x.e end order by x.n)
    from jsonb_array_elements(s.plans) with ordinality x(e, n));
end $$;

-- An online month is paid: the money goes to the family's balance (ref payme:<order>, once), the child is opened until
-- the end of the last day, the other unpaid links of the same offer are closed. A child who has become a student
-- meanwhile only gets the money on the balance.
create function public.obuna_start_paid(p_order bigint, p_now timestamptz default now())
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare o public.payme_orders; c public.sik_children; v_som bigint; v_until timestamptz; v_n integer; r record;
begin
  select * into o from public.payme_orders where id = p_order;
  select * into c from public.sik_children where id = o.child_id for update;
  if c.id is null then raise exception 'obuna_start_child'; end if;
  v_som := o.amount_tiyin / 100;
  insert into public.sik_money (parent_id, child_id, kind, amount, note, ref) values (c.parent_id, null, 'payment', v_som, 'Payme: onlayn oy va demo dars', 'payme:' || o.id)
  on conflict (ref) do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then return c.online_until; end if;
  if c.status <> 'student' then
    v_until := public.obuna_day_end(greatest(p_now, coalesce(c.online_until, p_now)) + make_interval(days => o.plan_days));
    update public.sik_children set status = 'trial', online_until = v_until, access_until = greatest(coalesce(access_until, v_until), v_until), updated_at = p_now where id = c.id;
    insert into public.sik_points (child_id, kind, points, ref, note) values (c.id, 'welcome', 10, 'welcome', 'Xush kelibsiz') on conflict (child_id, ref) do nothing;
  end if;
  update public.payme_orders x set status = 'cancelled', cancelled_at = p_now where x.child_id = c.id and x.plan is not null and x.status = 'new' and x.id <> o.id
    and not exists (select 1 from public.payme_transactions t where t.order_id = x.id and t.state in (1, 2));
  begin
    select * into r from public.sik_kv_receipt(case when char_length(btrim(coalesce(o.parent_name, ''))) >= 2 then o.parent_name else 'Ota-ona' end,
      case when char_length(btrim(coalesce(o.child_name, ''))) >= 2 then o.child_name else 'Farzand' end,
      case when char_length(coalesce(o.parent_phone, '')) between 7 and 30 then o.parent_phone end, 'Boshqa', format('Onlayn oy (%s kun) va 1 ta demo dars', o.plan_days), v_som, 'Payme', coalesce(o.paid_at, p_now));
    update public.payme_orders set receipt_id = r.receipt_id where id = o.id;
    update public.sik_money set receipt_id = r.receipt_id where ref = 'payme:' || o.id;
    insert into public.sik_notices (parent_id, child_id, kind, title, body) values (c.parent_id, c.id, 'payment', 'To‘lov qabul qilindi',
      case when v_until is null then format('+%s so‘m balansga tushdi', v_som) else format('%s: %s gacha ochiq (shu kun ham kiradi). 1 ta demo dars ham sizniki.', c.name, to_char((v_until - interval '1 second') at time zone 'Asia/Tashkent', 'DD.MM.YYYY')) end);
  exception when others then raise warning 'online month books % failed: %', o.id, sqlerrm; end;
  return v_until;
end $$;

create or replace function public.obuna_catch_up(p_child uuid, p_legacy uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in
    select o.* from public.payme_orders o
    where o.plan is not null and (o.child_id = p_child or o.legacy_id = p_legacy) and o.status in ('new', 'paid')
      and exists (select 1 from public.payme_transactions t where t.order_id = o.id and t.state = 2)
      and case when o.plan = 'start' then not exists (select 1 from public.sik_money m where m.ref = 'payme:' || o.id)
               else not exists (select 1 from public.obuna_periods x where x.order_id = o.id) end
  loop
    if r.status = 'new' then update public.payme_orders set status = 'paid', paid_at = now() where id = r.id and status = 'new'; -- the trigger opens it
    elsif r.plan = 'start' then perform public.obuna_start_paid(r.id);
    else perform public.obuna_open(r.child_id, r.legacy_id, r.plan, r.plan_days, r.amount_tiyin / 100, 'payme', r.id, r.telegram_user_id, null);
    end if;
  end loop;
end $$;

-- payme_orders_obuna (the trigger of every other plan) is left as it is and does not run for this one.
create function public.payme_orders_start()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c public.sik_children;
begin
  if new.status = 'paid' then
    begin perform public.obuna_start_paid(new.id, coalesce(new.paid_at, now()));
    exception when others then raise warning 'online month % failed: %', new.id, sqlerrm; end;
  elsif new.status = 'refunded' then
    begin
      select * into c from public.sik_children where id = new.child_id for update;
      if c.id is null or not exists (select 1 from public.sik_money m where m.ref = 'payme:' || new.id) then return new; end if;
      insert into public.sik_money (parent_id, child_id, kind, amount, note, ref) values (c.parent_id, null, 'refund', -(new.amount_tiyin / 100), 'Payme: pul qaytarildi', 'payme-back:' || new.id)
      on conflict (ref) do nothing;
      if found and c.status = 'trial' then -- a demo lesson already booked is for the staff to settle
        update public.sik_children set online_until = null, access_until = now(), updated_at = now(),
          status = case when exists (select 1 from public.sik_bookings b where b.child_id = c.id and b.status in ('check_sent', 'paid', 'attended', 'no_show', 'converted')) then 'trial' else 'new' end
        where id = c.id;
      end if;
    exception when others then raise warning 'online month refund % failed: %', new.id, sqlerrm; end;
  end if;
  return new;
end $$;
drop trigger payme_orders_obuna on public.payme_orders;
create trigger payme_orders_obuna after update of status on public.payme_orders for each row
  when (new.plan is distinct from 'start') execute function public.payme_orders_obuna();
create trigger payme_orders_start after update of status on public.payme_orders for each row
  when (new.plan = 'start' and new.status is distinct from old.status) execute function public.payme_orders_start();

-- The order as before; only the name on the Payme page differs for the online month.
create or replace function public.obuna_order(p_child uuid, p_legacy uuid, p_plan text, p_tg bigint, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; pl jsonb; v_id bigint; v_som bigint; v_days integer; v_to timestamptz; v_credit bigint;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not (w.applies or public.obuna_fresh(w.child_id, p_now)) then return jsonb_build_object('error', 'child'); end if;
  if not s.enabled or s.merchant_id = '' then return jsonb_build_object('error', 'pay_off'); end if;
  select e into pl from jsonb_array_elements(public.obuna_plans(w.child_id, p_now)) e where e->>'id' = p_plan;
  if pl is null then return jsonb_build_object('error', 'plan'); end if;
  v_som := (pl->>'som')::bigint; v_days := (pl->>'days')::integer; v_to := (pl->>'to')::timestamptz; v_credit := coalesce((pl->>'held')::bigint, 0);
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
      telegram_user_id, child_id, legacy_id, plan, plan_days, created_at, valid_until, credit_som)
    values ('monthly', v_som * 100, 'new', case when p_plan = 'start' then format('Super Intellekt Kids: onlayn oy (%s kun) va 1 ta demo dars', v_days) else format('Super Intellekt Kids kursi: %s kun', v_days) end, '1236095', left(w.parent_name, 160), w.phone,
      left(w.name, 160), w.age, p_tg, w.child_id, w.legacy_id, p_plan, v_days, p_now, v_to, v_credit)
    returning id into v_id;
  end if;
  return jsonb_build_object('order', v_id, 'som', v_som, 'days', v_days, 'merchant', s.merchant_id);
end $$;

do $$ declare f text; begin
  foreach f in array array['obuna_start_plan(uuid,timestamptz)', 'obuna_start_paid(bigint,timestamptz)', 'payme_orders_start()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
