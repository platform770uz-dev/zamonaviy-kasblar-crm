-- The 99 000 paid at the centre for one child keeps the first month's price for that child only, not for a brother or sister
-- who signs up without paying: the money already used by another child's trial does not count.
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
      or (c.created_at < s.first_until and (
        select floor(coalesce(sum(m.amount), 0) / coalesce((x.value->>'price')::numeric, 99000)) from public.sik_money m where m.parent_id = c.parent_id and m.kind in ('cash', 'payment')
          and coalesce(m.ref, '') not like 'payme:%' and m.amount > 0 and m.created_at < s.first_until
          and (m.amount <= coalesce((x.value->>'price')::bigint, 99000) or m.amount % coalesce((x.value->>'price')::bigint, 99000) = 0))
        > (select count(distinct b.child_id) from public.sik_bookings b where b.parent_id = c.parent_id and b.child_id <> c.id and b.status in ('paid', 'attended', 'no_show', 'converted') and b.paid_amount > 0
          and not exists (select 1 from public.payme_orders o where o.child_id = b.child_id and o.plan = 'start' and o.status = 'paid')))));
$$;
