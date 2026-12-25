-- Families pay through Payme only (owner, 2026-12-25: «должно оставить только пейми»). The card number, the photo of a
-- check and the cash request leave the family's screens; staff still enter cash by hand.
-- So a child with a seat waiting for the money must be able to pay in Payme too: the seat is then paid from the balance
-- by sik-lite (useBalance), as a demo lesson of the online month is.

-- A new child who may buy the online month: no paid seat, and no photo of a transfer waiting for the owner's word.
create function public.obuna_can_start(p_child uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sik_children c join public.obuna_settings s on s.id = 1 and s.enabled and s.new_window
    where c.id = p_child and c.status = 'new'
      and not exists (select 1 from public.sik_bookings b where b.child_id = c.id and b.status not in ('expired', 'cancelled', 'pending_payment'))
      and not exists (select 1 from public.sik_payments y where y.parent_id = c.parent_id and y.status = 'pending' and y.method = 'card'));
$$;
-- The same child is «new to the course» (the window is his first screen) when no child of the family is a student.
create or replace function public.obuna_fresh(p_child uuid, p_now timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select public.obuna_can_start(p_child) and not exists (select 1 from public.sik_children c join public.sik_children k on k.parent_id = c.parent_id
    where c.id = p_child and k.status = 'student');
$$;
create or replace function public.obuna_start_plan(p_child uuid, p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', 'start', 'days', s.start_days, 'start', true, 'som', greatest(1000, s.start_som - case when p.referred_by is null then 0
    else coalesce((select (x.value->>'friend_discount')::bigint from public.sik_settings x where x.key = 'referral'), 20000) end))
  from public.obuna_settings s join public.sik_children c on c.id = p_child join public.sik_parents p on p.telegram_id = c.parent_id
  where s.id = 1 and s.start_som > 0 and public.obuna_can_start(p_child);
$$;

-- The order as before; a brother or sister of a student may buy the online month too.
create or replace function public.obuna_order(p_child uuid, p_legacy uuid, p_plan text, p_tg bigint, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare w record; s public.obuna_settings; pl jsonb; v_id bigint; v_som bigint; v_days integer; v_to timestamptz; v_credit bigint;
begin
  select * into s from public.obuna_settings where id = 1;
  select * into w from public.obuna_person(p_child, p_legacy);
  if w is null or not (w.applies or public.obuna_fresh(w.child_id, p_now) or (p_plan = 'start' and public.obuna_can_start(w.child_id))) then return jsonb_build_object('error', 'child'); end if;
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

revoke all on function public.obuna_can_start(uuid) from public, anon, authenticated;
grant execute on function public.obuna_can_start(uuid) to service_role;
