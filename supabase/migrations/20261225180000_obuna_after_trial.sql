-- After a trial the first month costs the same lower price less the money paid for the trial (owner, 2026-12-25: 300 000 -
-- 99 000 = 201 000 until December 31): the bot's offer says so, and so does the payment window of a child who has
-- moved to the course after a paid trial and has not paid a month yet. The trial's money waits on the family's balance
-- (sik_money), so the month is booked at the full lower price and takes both.

alter table public.payme_orders add column credit_som bigint not null default 0 check (credit_som >= 0); -- the family's money already on the balance that the month takes too

create or replace function public.obuna_plans(p_child uuid, p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.obuna_settings; v_usual jsonb; v_som bigint; v_then jsonb; v_to timestamptz; v_held bigint := 0; v_until timestamptz; v_price bigint;
begin
  select * into s from public.obuna_settings where id = 1;
  if not (s.first_som > 0 and p_now < s.first_until) or p_child is null then return s.plans; end if;
  v_usual := s.plans->0->'som'; v_som := s.first_som; v_then := v_usual; v_to := s.first_until;
  if not public.obuna_fresh(p_child, p_now) then
    -- a student after a paid trial whose first month is not paid yet
    if not exists (select 1 from public.sik_children c where c.id = p_child and c.status = 'student')
      or not exists (select 1 from public.sik_bookings b where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0)
      or exists (select 1 from public.obuna_periods o where o.child_id = p_child and o.cancelled_at is null and o.source <> 'defer')
      or exists (select 1 from public.sik_money m where m.child_id = p_child and m.kind = 'month' and not exists (
        select 1 from public.sik_money x where x.ref = replace(m.ref, 'obuna:', 'obuna-back:') and x.ref <> m.ref)) then return s.plans; end if;
    select b.paid_amount, b.credit_until into v_held, v_until from public.sik_bookings b
    where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0 and b.credit_until > p_now
      and not exists (select 1 from public.sik_money m where m.ref = 'trial:' || b.id) order by b.credit_until desc limit 1;
    if v_held is null then v_held := 0;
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
    values ('monthly', v_som * 100, 'new', format('Super Intellekt Kids kursi: %s kun', v_days), '1236095', left(w.parent_name, 160), w.phone,
      left(w.name, 160), w.age, p_tg, w.child_id, w.legacy_id, p_plan, v_days, p_now, v_to, v_credit)
    returning id into v_id;
  end if;
  return jsonb_build_object('order', v_id, 'som', v_som, 'days', v_days, 'merchant', s.merchant_id);
end $$;

create or replace function public.payme_orders_obuna()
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
        values (v_parent, new.child_id, 'month', -(v_som + new.credit_som), v_note, 'obuna:' || new.id) on conflict (ref) do nothing;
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
          (v_parent, new.child_id, 'adjust', v_som + new.credit_som, 'Bekor qilingan to‘lov', 'obuna-back:' || new.id) on conflict (ref) do nothing;
      end if;
    exception when others then raise warning 'obuna refund % failed: %', new.id, sqlerrm; end;
  end if;
  return new;
end $$;

do $$ begin
  revoke all on function public.obuna_plans(uuid, timestamptz) from public, anon, authenticated;
  grant execute on function public.obuna_plans(uuid, timestamptz) to service_role;
end $$;
