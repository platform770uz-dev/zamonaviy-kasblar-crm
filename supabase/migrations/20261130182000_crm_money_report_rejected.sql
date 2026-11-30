-- Сверка: пары «квитанция ↔ платёж CRM», отмеченные «Это разные деньги», больше не показываются (2026-11-30).

-- Отчёт за месяц (по Ташкенту) для дашборда: суммы, сравнение с прошлым месяцем, 6 месяцев, разрезы, расходы,
-- план, платежи месяца и квитанции, которые, возможно, уже есть в CRM (тот же телефон, ±60 дней). Квитанция
-- попадает в сверку, если она сама или похожий платёж CRM — в этом месяце: в CRM платёж часто вносили позже.
-- Пары, о которых руководитель сказал «разные деньги», в сверку больше не попадают.
create or replace function public.crm_money_report(p_month date default null)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_month date := date_trunc('month', coalesce(p_month, (now() at time zone 'Asia/Tashkent')::date))::date;
  v_from timestamptz := v_month::timestamp at time zone 'Asia/Tashkent';
  v_to timestamptz := (v_month + interval '1 month')::timestamp at time zone 'Asia/Tashkent';
  v_prev timestamptz := (v_month - interval '1 month')::timestamp at time zone 'Asia/Tashkent';
  v_six timestamptz := (v_month - interval '5 months')::timestamp at time zone 'Asia/Tashkent';
  v_result jsonb;
begin
  if not public.crm_can_manage('money') then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  perform crm_private.money_autolink();
  with allitems as materialized (
    select * from crm_private.money_items()
  ), items as (
    select * from allitems where at >= v_six and at < v_to
  ), cur as (
    select * from items where at >= v_from
  ), prev as (
    select * from items where at >= v_prev and at < v_from
  ), months as (
    select gs::date as m,
      coalesce((select sum(i.amount) from items i
        where i.at >= (gs at time zone 'Asia/Tashkent') and i.at < ((gs + interval '1 month') at time zone 'Asia/Tashkent')), 0) as total
    from generate_series(v_month - interval '5 months', v_month::timestamp, interval '1 month') gs
  ), settings as (
    select * from public.crm_month_money where month = v_month
  )
  select jsonb_build_object(
    'ok', true,
    'month', to_char(v_month, 'YYYY-MM-DD'),
    'total', coalesce((select sum(amount) from cur), 0),
    'refunds', coalesce((select sum(amount) from cur where amount < 0), 0),
    'prev_total', coalesce((select sum(amount) from prev), 0),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('m', to_char(m, 'YYYY-MM-DD'), 'total', total) order by m), '[]'::jsonb) from months),
    'by_source', (select coalesce(jsonb_object_agg(src, s), '{}'::jsonb) from (select src, sum(amount) as s from cur group by src) x),
    'by_direction', (select coalesce(jsonb_object_agg(direction, s), '{}'::jsonb) from (select direction, sum(amount) as s from cur where amount > 0 group by direction) x),
    'by_method', (select coalesce(jsonb_object_agg(method, s), '{}'::jsonb) from (select method, sum(amount) as s from cur where amount > 0 group by method) x),
    'expenses', jsonb_build_object(
      'operators', coalesce((select sum(c.amount) from public.operator_commissions c where c.created_at >= v_from and c.created_at < v_to), 0),
      'teachers', coalesce((select sum(c.amount) from public.sik_teacher_commissions c where c.created_at >= v_from and c.created_at < v_to), 0),
      'ads', (select ads_spend from settings)),
    'plan', (select revenue_plan from settings),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('src', src, 'ref', ref, 'at', at, 'amount', amount, 'method', method,
        'direction', direction, 'who', who, 'note', note, 'receipt_no', receipt_no, 'linked', linked) order by at desc), '[]'::jsonb) from cur),
    'suspects', (select coalesce(jsonb_agg(jsonb_build_object('receipt', r.ref, 'at', r.at, 'amount', r.amount, 'who', r.who,
        'receipt_no', r.receipt_no,
        'candidates', (select jsonb_agg(jsonb_build_object('id', p.ref, 'at', p.at, 'amount', p.amount, 'who', p.who, 'linked', p.linked) order by p.at)
          from allitems p where p.src = 'crm' and p.phone9 = r.phone9 and abs(extract(epoch from p.at - r.at)) <= 60 * 86400
            and not exists (select 1 from public.crm_receipt_links x where x.receipt_id::text = r.ref and x.payment_id::text = p.ref and x.how = 'rejected'))
      ) order by r.at desc), '[]'::jsonb)
      from allitems r
      where r.src = 'receipt' and r.phone9 is not null
        and exists (select 1 from allitems p where p.src = 'crm' and p.phone9 = r.phone9 and abs(extract(epoch from p.at - r.at)) <= 60 * 86400
          and ((r.at >= v_from and r.at < v_to) or (p.at >= v_from and p.at < v_to))
          and not exists (select 1 from public.crm_receipt_links x where x.receipt_id::text = r.ref and x.payment_id::text = p.ref and x.how = 'rejected')))
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.crm_money_report(date) from public, anon;
grant execute on function public.crm_money_report(date) to authenticated;
