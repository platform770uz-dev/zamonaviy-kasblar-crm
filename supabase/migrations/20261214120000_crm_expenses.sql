-- «Chiqim» — расходы в блоке «Поступления» на дашборде (решения владельца 2026-12-14, опрос):
-- кнопка «+ Расход» рядом с «Задать план», список расходов месяца, чистая прибыль считается сама;
-- статьи — зарплата сотрудников, реклама (вместо плитки «Реклама»), материалы и прочее;
-- 10% операторам и 20% учителям CRM по-прежнему считает сама — в «Chiqim» их не вносят, чтобы не вычесть дважды;
-- вносят руководитель и сотрудники с разделом «Поступления» (crm_can_manage('money')).
-- Чистая прибыль = поступления − 10% операторам − 20% учителям − расходы месяца.

create table if not exists public.crm_expenses (
  id uuid primary key default gen_random_uuid(),
  spent_at timestamptz not null,
  category text not null check (category in ('salary', 'ads', 'other')),
  amount bigint not null check (amount > 0 and amount <= 100000000000),
  recipient text check (recipient is null or length(recipient) between 1 and 120),  -- зарплата: кому; реклама: где; прочее: за что
  method text check (method is null or method in ('cash', 'card', 'transfer')),
  note text check (note is null or length(note) between 1 and 500),
  created_by uuid,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 300)
);
create index if not exists crm_expenses_spent_idx on public.crm_expenses (spent_at) where cancelled_at is null;
alter table public.crm_expenses enable row level security;
revoke all on public.crm_expenses from anon, authenticated;

-- Реклама, введённая раньше в плитку «Реклама» (crm_month_money.ads_spend), переходит в расходы: плитки больше нет.
-- На 2026-12-14 таких строк нет (таблица пустая); перенос — на случай, если кто-то успеет ввести до выкладки.
insert into public.crm_expenses (spent_at, category, amount, note, created_by, created_at)
select (m.month::timestamp + interval '12 hours') at time zone 'Asia/Tashkent', 'ads', m.ads_spend,
       'Реклама за месяц (из плитки «Реклама»)', m.updated_by, m.updated_at
  from public.crm_month_money m
 where m.ads_spend > 0;
update public.crm_month_money set ads_spend = null where ads_spend is not null;

-- «+ Расход». Сегодня — время сейчас, прошлый день — полдень по Ташкенту (это решает страница, как у платежей).
create or replace function public.crm_expense_add(p_category text, p_amount bigint, p_spent_at timestamptz,
  p_recipient text default null, p_method text default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_recipient text := left(nullif(btrim(coalesce(p_recipient, '')), ''), 120);
  v_note text := left(nullif(btrim(coalesce(p_note, '')), ''), 500);
  v_id uuid;
begin
  if not public.crm_can_manage('money') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if p_category is null or p_category not in ('salary', 'ads', 'other') then
    return jsonb_build_object('ok', false, 'error', 'category');
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000000 then
    return jsonb_build_object('ok', false, 'error', 'amount');
  end if;
  if p_spent_at is null or p_spent_at > now() + interval '1 hour' or p_spent_at < now() - interval '400 days' then
    return jsonb_build_object('ok', false, 'error', 'date');
  end if;
  if p_category in ('salary', 'other') and v_recipient is null then
    return jsonb_build_object('ok', false, 'error', 'recipient');
  end if;
  if p_method is not null and p_method not in ('cash', 'card', 'transfer') then
    return jsonb_build_object('ok', false, 'error', 'method');
  end if;
  insert into public.crm_expenses (spent_at, category, amount, recipient, method, note, created_by)
  values (p_spent_at, p_category, p_amount, v_recipient, p_method, v_note, auth.uid())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;
revoke all on function public.crm_expense_add(text, bigint, timestamptz, text, text, text) from public, anon;
grant execute on function public.crm_expense_add(text, bigint, timestamptz, text, text, text) to authenticated;

-- «Удалить» у расхода: ничего не стирается, расход отменяется (кто, когда, причина) и перестаёт считаться.
create or replace function public.crm_expense_cancel(p_id uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not public.crm_can_manage('money') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  update public.crm_expenses
     set cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = left(nullif(btrim(coalesce(p_reason, '')), ''), 300)
   where id = p_id and cancelled_at is null
  returning id into v_id;
  if v_id is null then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.crm_expense_cancel(uuid, text) from public, anon;
grant execute on function public.crm_expense_cancel(uuid, text) to authenticated;

-- План выручки остаётся в окне «План на месяц»; реклама теперь — расходы, поэтому p_ads больше не пишется
-- (параметр оставлен, чтобы старая страница из кэша не получила ошибку).
create or replace function public.crm_money_set_month(p_month date, p_plan bigint, p_ads bigint)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.crm_can_manage('money') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if p_month is null or coalesce(p_plan, 0) < 0 or coalesce(p_plan, 0) > 100000000000 then
    return jsonb_build_object('ok', false, 'error', 'bad_value');
  end if;
  insert into public.crm_month_money (month, revenue_plan, updated_at, updated_by)
  values (date_trunc('month', p_month)::date, p_plan, now(), auth.uid())
  on conflict (month) do update set revenue_plan = excluded.revenue_plan, updated_at = now(), updated_by = auth.uid();
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.crm_money_set_month(date, bigint, bigint) from public, anon;
grant execute on function public.crm_money_set_month(date, bigint, bigint) to authenticated;

-- Отчёт: всё как в 20261130183000, плюс расходы месяца (expenses.salary / ads / other / chiqim), список расходов
-- (expense_items, «кто внёс» — crm_private.user_label) и прежние получатели по статьям (expense_recipients) для подсказок.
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
  ), exp as (
    select * from public.crm_expenses e where e.cancelled_at is null and e.spent_at >= v_from and e.spent_at < v_to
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
      'salary', coalesce((select sum(amount) from exp where category = 'salary'), 0),
      'ads', coalesce((select sum(amount) from exp where category = 'ads'), 0),
      'other', coalesce((select sum(amount) from exp where category = 'other'), 0),
      'chiqim', coalesce((select sum(amount) from exp), 0)),
    'expense_items', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'at', e.spent_at, 'category', e.category,
        'amount', e.amount, 'recipient', e.recipient, 'method', e.method, 'note', e.note,
        'added_by', crm_private.user_label(e.created_by)) order by e.spent_at desc, e.created_at desc), '[]'::jsonb) from exp e),
    'expense_recipients', (select coalesce(jsonb_object_agg(r.category, r.names), '{}'::jsonb) from (
        select x.category, jsonb_agg(x.recipient order by x.last_at desc) as names
          from (select e.category, e.recipient, max(e.spent_at) as last_at,
                       row_number() over (partition by e.category order by max(e.spent_at) desc) as rn
                  from public.crm_expenses e
                 where e.cancelled_at is null and e.recipient is not null and e.spent_at > now() - interval '400 days'
                 group by e.category, e.recipient) x
         where x.rn <= 30
         group by x.category) r),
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
