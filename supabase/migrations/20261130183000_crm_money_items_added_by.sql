-- «Платежи месяца» на дашборде: у каждого платежа — кто его внёс (решение владельца 2026-11-30: «все платежи —
-- кто добавил, какой платёж поступил и откуда»). Сортировка — по дате оплаты (у квитанции — её дата).

-- Кто внёс платёж: имя Google-сотрудника, администратора квитанций, админа из Telegram или «Общий вход по PIN».
create or replace function crm_private.user_label(p uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select case when p is null then null else coalesce(
    (select nullif(btrim(s.full_name), '') from public.crm_staff s where s.user_id = p),
    (select nullif(btrim(a.full_name), '') from public.kv_admins a where a.user_id = p),
    (select nullif(btrim(t.ism), '') from auth.users u join public.tg_chatlar t on t.chat_id::text = (u.raw_app_meta_data->>'crm_telegram_chat_id')
      where u.id = p limit 1),
    (select 'Общий вход по PIN' from public.crm_web_login w where w.auth_user_id = p limit 1),
    (select nullif(btrim(u.raw_user_meta_data->>'full_name'), '') from auth.users u where u.id = p),
    (select nullif(btrim(s.email), '') from public.crm_staff s where s.user_id = p),
    '—') end;
$$;
revoke all on function crm_private.user_label(uuid) from public, anon, authenticated;

-- Все деньги одной таблицей: источник, дата, сумма (возврат — с минусом), способ, направление, кто платил и кто внёс.
-- Направления: course — обучение, trial — пробные уроки, other — другое.
drop function if exists crm_private.money_items();
create function crm_private.money_items()
returns table (src text, ref text, at timestamptz, amount bigint, method text, direction text, who text, phone9 text,
  note text, receipt_no integer, linked boolean, added_by text)
language sql stable security definer set search_path = ''
as $$
  with links as (
    select l.receipt_id, l.payment_id from public.crm_receipt_links l where l.how <> 'rejected'
  ), crm as (
    select p.id, p.paid_at, p.amount, p.method, p.note, p.cancelled_at, r.values as v, p.created_by
    from public.student_payments p left join public.custom_records r on r.id = p.record_id
    union all
    select (e->>'id')::uuid, (e->>'paid_at')::timestamptz, (e->>'amount')::bigint, e->>'method', e->>'note',
      nullif(e->>'cancelled_at', '')::timestamptz, d.values, nullif(e->>'created_by', '')::uuid
    from public.deleted_custom_records d,
      jsonb_array_elements(case when jsonb_typeof(d.related->'payments') = 'array' then d.related->'payments' else '[]'::jsonb end) e
    where (e->>'id') is not null and not exists (select 1 from public.student_payments s where s.id = (e->>'id')::uuid)
  )
  select 'crm', c.id::text,
    least(c.paid_at, coalesce((select min(k.paid_at) from links l join public.kv_receipts k on k.id = l.receipt_id where l.payment_id = c.id), c.paid_at)),
    c.amount,
    coalesce(c.method, (select crm_private.receipt_method(k.method) from links l join public.kv_receipts k on k.id = l.receipt_id
      where l.payment_id = c.id order by k.paid_at limit 1), 'unknown'),
    'course', coalesce(nullif(btrim(c.v->>'Имя'), ''), ''), crm_private.phone9(c.v->>'Телефон'), c.note,
    (select min(k.number) from links l join public.kv_receipts k on k.id = l.receipt_id where l.payment_id = c.id),
    exists (select 1 from links l where l.payment_id = c.id),
    crm_private.user_label(c.created_by)
  from crm c where c.cancelled_at is null
  union all
  select 'bot', m.id::text, m.created_at, m.amount,
    case when m.kind = 'refund' then 'refund' when m.kind = 'cash' or sp.method = 'cash' then 'cash' else 'card' end,
    case when sp.purpose = 'trial' then 'trial' else 'course' end,
    coalesce(nullif(btrim(ch.name), ''), nullif(btrim(par.parent_name), ''), nullif(btrim(par.tg_name), ''), ''),
    crm_private.phone9(par.phone), m.note, k.number, m.receipt_id is not null,
    coalesce((select nullif(btrim(t.ism), '') from public.tg_chatlar t where t.chat_id = m.created_by),
      (select nullif(btrim(st.name), '') from public.sik_staff st where st.telegram_id = m.created_by), 'Бот Super Intellekt Kids')
  from public.sik_money m
  left join public.sik_payments sp on sp.id = m.payment_id
  left join public.sik_children ch on ch.id = m.child_id
  left join public.sik_parents par on par.telegram_id = m.parent_id
  left join public.kv_receipts k on k.id = m.receipt_id
  where (m.kind in ('payment', 'cash') and m.amount > 0) or (m.kind = 'refund' and m.amount < 0)
  union all
  select 'payme', o.id::text, o.paid_at, (o.amount_tiyin / 100)::bigint, 'payme',
    case when o.kind = 'booking' then 'trial' else 'course' end,
    coalesce(nullif(btrim(o.child_name), ''), nullif(btrim(o.parent_name), ''), ''), crm_private.phone9(o.parent_phone), o.title, null::integer, false, 'Payme'
  from public.payme_orders o where o.paid_at is not null and o.status in ('paid', 'refunded')
  union all
  select 'payme', o.id::text || ':refund', o.cancelled_at, -(o.amount_tiyin / 100)::bigint, 'refund',
    case when o.kind = 'booking' then 'trial' else 'course' end,
    coalesce(nullif(btrim(o.child_name), ''), nullif(btrim(o.parent_name), ''), ''), crm_private.phone9(o.parent_phone), o.title, null::integer, false, 'Payme'
  from public.payme_orders o where o.status = 'refunded' and o.paid_at is not null and o.cancelled_at is not null
  union all
  select 'receipt', k.id::text, k.paid_at, k.amount, crm_private.receipt_method(k.method),
    case when k.purpose = 'Sinov mashgʻuloti' then 'trial' when k.purpose = 'Boshqa' then 'other' else 'course' end,
    coalesce(nullif(btrim(k.child_name), ''), btrim(k.payer_name)), crm_private.phone9(k.phone),
    coalesce(k.purpose_other, k.purpose), k.number, false, crm_private.user_label(k.created_by)
  from public.kv_receipts k
  where k.status = 'active'
    and not exists (select 1 from public.sik_money m where m.receipt_id = k.id)
    and not exists (select 1 from public.sik_payments p where p.receipt_id = k.id)
    and not exists (select 1 from links l where l.receipt_id = k.id);
$$;

revoke all on function crm_private.money_items() from public, anon, authenticated;

-- Отчёт за месяц (по Ташкенту) для дашборда: суммы, сравнение с прошлым месяцем, 6 месяцев, разрезы, расходы,
-- план, платежи месяца и квитанции, которые, возможно, уже есть в CRM (тот же телефон, ±60 дней). Квитанция
-- попадает в сверку, если она сама или похожий платёж CRM — в этом месяце: в CRM платёж часто вносили позже.
-- Пары, о которых руководитель сказал «разные деньги», в сверку больше не попадают. У платежа — кто его внёс.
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
        'direction', direction, 'who', who, 'note', note, 'receipt_no', receipt_no, 'linked', linked, 'added_by', added_by) order by at desc), '[]'::jsonb) from cur),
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
