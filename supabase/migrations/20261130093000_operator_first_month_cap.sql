-- Operator panel: the cap of the first month takes the month the owner really charged even when it is lower than the
-- price the bot offers now (the first version returned the higher of the two). The offer price is used only when no
-- child of the family counts yet.
create or replace function public.operator_first_month_cap(p_parent bigint, p_at timestamptz)
returns bigint language plpgsql stable security definer set search_path = '' as $$
declare
  v_course numeric;
  v_pct numeric;
  v_offer bigint;
  v_cap bigint;
begin
  select coalesce((s.value->>'course_price')::numeric, 0) into v_course from public.sik_settings s where s.key = 'prices';
  select least(90, greatest(0, coalesce((d->>'pct')::numeric, 0))) into v_pct
  from public.sik_settings s, jsonb_array_elements(s.value) d
  where s.key = 'discounts' and jsonb_typeof(s.value) = 'array' and (d->>'until')::timestamptz > p_at
  order by (d->>'until')::timestamptz limit 1;
  v_offer := round(coalesce(v_course, 0) * (100 - coalesce(v_pct, 0)) / 100);
  select coalesce(sum(coalesce(
    (select abs(m.amount) from public.sik_money m where m.child_id = c.id and m.kind = 'month' order by m.created_at limit 1), v_offer)), 0)
  into v_cap
  from public.sik_children c
  where c.parent_id = p_parent and (c.status in ('trial', 'student') or (c.status = 'new' and c.created_at > p_at - interval '14 days'));
  if coalesce(v_cap, 0) > 0 then return v_cap; end if;
  return v_offer;
end $$;
