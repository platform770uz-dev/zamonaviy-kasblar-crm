-- The first month for 300 000 gets a real last day again (owner, 2026-12-28: «Да, до 31 декабря»): who has paid the 99 000
-- before obuna_settings.first_until keeps the price afterwards without a date (300 000 less the 99 000), also when the demo
-- lesson is later; from that moment on everybody else sees the usual price.
-- Turned on by: update obuna_settings set first_until = '2027-01-01 00:00+05' where id = 1;  back: first_until = null.

-- the line about the offer and its last day on the 99 000 screen; off until the owner has seen it
alter table public.obuna_settings add column if not exists first_show boolean not null default false;

-- Did this child's family pay the 99 000 in time? The online month in Payme (an order made in time may be paid within the
-- hour after), a paid trial, or the money taken at the centre before a lesson day was chosen. No last day: true for nobody.
create or replace function public.obuna_first_kept(p_child uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.obuna_settings s join public.sik_children c on c.id = p_child
    left join public.sik_settings x on x.key = 'prices'
    where s.id = 1 and s.first_som > 0 and s.first_until is not null and (
      exists (select 1 from public.payme_orders o where o.child_id = c.id and o.plan = 'start' and o.status = 'paid'
        and (o.paid_at < s.first_until or (o.created_at < s.first_until and o.paid_at < s.first_until + interval '1 hour')))
      or exists (select 1 from public.sik_bookings b where b.child_id = c.id and b.status in ('paid', 'attended', 'no_show', 'converted')
        and b.paid_amount > 0 and b.paid_at < s.first_until)
      or (c.created_at < s.first_until and exists (select 1 from public.sik_money m where m.parent_id = c.parent_id and m.kind in ('cash', 'payment') and coalesce(m.ref, '') not like 'payme:%' and m.amount > 0
        and m.created_at < s.first_until and (m.amount <= coalesce((x.value->>'price')::bigint, 99000) or m.amount % coalesce((x.value->>'price')::bigint, 99000) = 0)))));
$$;
create or replace function public.obuna_first_kept_of(p_children uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(k), '[]'::jsonb) from unnest(p_children) k where public.obuna_first_kept(k);
$$;
revoke all on function public.obuna_first_kept(uuid) from public, anon, authenticated;
revoke all on function public.obuna_first_kept_of(uuid[]) from public, anon, authenticated;
grant execute on function public.obuna_first_kept(uuid), public.obuna_first_kept_of(uuid[]) to service_role;

create or replace function public.obuna_plans(p_child uuid, p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.obuna_settings; v_usual jsonb; v_som bigint; v_then jsonb; v_to timestamptz; v_held bigint := 0; v_until timestamptz; v_price bigint; v_start jsonb; v_online boolean; v_kept boolean;
begin
  select * into s from public.obuna_settings where id = 1;
  if s.start_som > 0 and p_child is not null then
    v_start := public.obuna_start_plan(p_child, p_now);
    if v_start is not null then return jsonb_build_array(v_start); end if;
  end if;
  v_kept := s.first_until is not null and p_child is not null and public.obuna_first_kept(p_child); -- paid in time: the price stays, without a date
  if not (s.first_som > 0 and (s.first_until is null or v_kept or p_now < s.first_until)) or p_child is null then return s.plans; end if;
  v_usual := s.plans->0->'som'; v_som := s.first_som; v_then := v_usual; v_to := case when v_kept then null else s.first_until end;
  if not public.obuna_fresh(p_child, p_now) then
    -- a student after a paid trial, or after an online month without a demo lesson, whose first month is not paid yet
    v_online := exists (select 1 from public.sik_children c where c.id = p_child and c.online_until is not null)
      and not exists (select 1 from public.sik_bookings b where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted'));
    if not exists (select 1 from public.sik_children c where c.id = p_child and c.status = 'student')
      or not (v_online or exists (select 1 from public.sik_bookings b where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0))
      or exists (select 1 from public.obuna_periods o where o.child_id = p_child and o.cancelled_at is null and o.source <> 'defer')
      or exists (select 1 from public.sik_money m where m.child_id = p_child and m.kind = 'month' and not exists (
        select 1 from public.sik_money x where x.ref = replace(m.ref, 'obuna:', 'obuna-back:') and x.ref <> m.ref)) then return s.plans; end if;
    if v_online then v_held := s.start_som; v_until := v_to;
    else
      select b.paid_amount, b.credit_until into v_held, v_until from public.sik_bookings b
      where b.child_id = p_child and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0 and (s.first_until is null or v_kept or b.credit_until > p_now)
        and not exists (select 1 from public.sik_money m where m.ref = 'trial:' || b.id) order by b.credit_until desc limit 1;
    end if;
    if coalesce(v_held, 0) = 0 then v_held := 0;
    else
      select (x.value->>'price')::bigint into v_price from public.sik_settings x where x.key = 'prices';
      v_som := greatest(v_som - coalesce(v_price, 99000), 1000);
      if not v_kept and v_until < s.first_until then v_to := v_until; v_then := to_jsonb(s.first_som); end if;
    end if;
  end if;
  return (select jsonb_agg(case when x.n = 1 then x.e || jsonb_build_object('som', v_som, 'then', v_then, 'to', v_to)
      || case when v_held > 0 then jsonb_build_object('held', v_held) else '{}'::jsonb end else x.e end order by x.n)
    from jsonb_array_elements(s.plans) with ordinality x(e, n));
end $$;
