-- The first month for 300 000 without a last day (owner, 2026-12-25: «Да, продли»): it lasts until he ends it, with one
-- setting: update obuna_settings set first_som = 0. first_until empty = no date; a date in it works as before.
-- Only for a child whose family paid the 99 000 (an online month or a trial): 300 000 less the 99 000. The 99 000 counts
-- at any time while the offer has no date, not only for 48 hours after the lesson. The next months are at the usual price.
alter table public.obuna_settings alter column first_until drop not null, alter column first_until drop default;

create or replace function public.obuna_plans(p_child uuid, p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.obuna_settings; v_usual jsonb; v_som bigint; v_then jsonb; v_to timestamptz; v_held bigint := 0; v_until timestamptz; v_price bigint; v_start jsonb; v_online boolean;
begin
  select * into s from public.obuna_settings where id = 1;
  if s.start_som > 0 and p_child is not null then
    v_start := public.obuna_start_plan(p_child, p_now);
    if v_start is not null then return jsonb_build_array(v_start); end if;
  end if;
  if not (s.first_som > 0 and (s.first_until is null or p_now < s.first_until)) or p_child is null then return s.plans; end if;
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
      where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0 and (s.first_until is null or b.credit_until > p_now)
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

-- As before; only an order at a lowered price without a date gets its own last day.
create or replace function public.obuna_order(p_child uuid, p_legacy uuid, p_plan text, p_tg bigint, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; pl jsonb; v_id bigint; v_som bigint; v_days integer; v_to timestamptz; v_credit bigint; v_low boolean;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not (w.applies or public.obuna_fresh(w.child_id, p_now) or (p_plan = 'start' and public.obuna_can_start(w.child_id))) then return jsonb_build_object('error', 'child'); end if;
  if not s.enabled or s.merchant_id = '' then return jsonb_build_object('error', 'pay_off'); end if;
  select e into pl from jsonb_array_elements(public.obuna_plans(w.child_id, p_now)) e where e->>'id' = p_plan;
  if pl is null then return jsonb_build_object('error', 'plan'); end if;
  v_som := (pl->>'som')::bigint; v_days := (pl->>'days')::integer; v_to := (pl->>'to')::timestamptz; v_credit := coalesce((pl->>'held')::bigint, 0);
  v_low := v_to is null and pl ? 'then'; -- a lowered price without a date: its link lives for a week, so that it cannot be paid twice or long after the end of the offer
  perform pg_advisory_xact_lock(7426010, hashtext(coalesce(w.legacy_id, w.child_id)::text));
  select o.id into v_id from public.payme_orders o
  where o.plan = p_plan and o.plan_days = v_days and o.amount_tiyin = v_som * 100 and o.status = 'new' and case when v_low then o.valid_until > p_now + interval '1 day' else o.valid_until is not distinct from v_to end
    and (o.child_id = w.child_id or o.legacy_id = w.legacy_id) and o.created_at > p_now - interval '7 days'
    and not exists (select 1 from public.payme_transactions t where t.order_id = o.id and t.state in (1, 2))
  order by o.id desc limit 1;
  if v_id is null then
    if (select count(*) from public.payme_orders o where o.plan is not null and (o.child_id = w.child_id or o.legacy_id = w.legacy_id)
        and o.created_at > p_now - interval '1 day') >= 20 then return jsonb_build_object('error', 'tries'); end if;
    insert into public.payme_orders (kind, amount_tiyin, status, title, package_code, parent_name, parent_phone, child_name, child_age,
      telegram_user_id, child_id, legacy_id, plan, plan_days, created_at, valid_until, credit_som)
    values ('monthly', v_som * 100, 'new', case when p_plan = 'start' then format('Super Intellekt Kids: onlayn oy (%s kun) va 1 ta demo dars', v_days) else format('Super Intellekt Kids kursi: %s kun', v_days) end, '1236095', left(w.parent_name, 160), w.phone,
      left(w.name, 160), w.age, p_tg, w.child_id, w.legacy_id, p_plan, v_days, p_now, case when v_low then p_now + interval '7 days' else v_to end, v_credit)
    returning id into v_id;
  end if;
  return jsonb_build_object('order', v_id, 'som', v_som, 'days', v_days, 'merchant', s.merchant_id);
end $$;

update public.obuna_settings set first_until = null, updated_at = now() where id = 1;
