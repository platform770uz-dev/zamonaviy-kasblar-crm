-- Operator panel: the numbers of the operators' earnings, summed in the database (PostgREST returns at most 1000
-- rows a call, so the rows are not added up in the Edge Function).
-- unpaid = credited and not yet paid out by the owner (below zero after a refund of a paid-out deal);
-- month = credited since p_month_start; paid = paid out so far; deals = families that brought money since
-- p_month_start.
create or replace function public.operator_money(p_operators bigint[], p_month_start timestamptz)
returns table (operator_id bigint, unpaid bigint, month bigint, paid bigint, deals integer)
language sql stable security definer set search_path = '' as $$
  select o.id,
    coalesce((select sum(c.amount) from public.operator_commissions c where c.operator_id = o.id and c.payout_id is null), 0)::bigint,
    coalesce((select sum(c.amount) from public.operator_commissions c where c.operator_id = o.id and c.created_at >= p_month_start), 0)::bigint,
    coalesce((select sum(p.amount) from public.operator_payouts p where p.operator_id = o.id), 0)::bigint,
    (select count(*) from (
      select 1 from public.operator_commissions c
      where c.operator_id = o.id and c.created_at >= p_month_start and c.kind in ('payment', 'manual') and c.amount > 0
      group by coalesce(c.parent_id::text, 'row' || c.id::text)) d)::integer
  from unnest(p_operators) as o(id);
$$;

-- The owner's list: every operator who works now or has ever earned something, with his numbers and the leads he holds.
create or replace function public.operator_money_all(p_month_start timestamptz)
returns table (operator_id bigint, name text, username text, active boolean, unpaid bigint, month bigint, paid bigint, deals integer, leads integer)
language sql stable security definer set search_path = '' as $$
  with ids as (
    select s.chat_id as id from public.skript_operatorlar s where s.holat = 'faol'
    union select c.operator_id from public.operator_commissions c
    union select p.operator_id from public.operator_payouts p
  )
  select i.id, s.ism, s.username, coalesce(s.holat = 'faol', false), m.unpaid, m.month, m.paid, m.deals,
    (select count(*) from public.operator_lead_claims l where l.operator_id = i.id and l.released_at is null)::integer
  from ids i
  left join public.skript_operatorlar s on s.chat_id = i.id
  cross join lateral public.operator_money(array[i.id], p_month_start) m
  order by coalesce(s.holat = 'faol', false) desc, m.unpaid desc, i.id;
$$;

revoke all on function public.operator_money(bigint[], timestamptz) from public, anon, authenticated;
revoke all on function public.operator_money_all(timestamptz) from public, anon, authenticated;
grant execute on function public.operator_money(bigint[], timestamptz) to service_role;
grant execute on function public.operator_money_all(timestamptz) to service_role;
