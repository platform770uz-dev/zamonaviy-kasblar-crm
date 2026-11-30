-- Поступления по месяцам на дашборде и запись звонка в «Вакансиях» (решения владельца 2026-11-30).
--
-- Поступления: деньги из всех мест в одном отчёте — оплаты учеников в CRM (student_payments и платежи учеников
-- из архива), оплаты бота Super Intellekt Kids (sik_money: payment, cash; refund — возврат), Payme (payme_orders)
-- и квитанции (kv_receipts). Квитанция — документ на те же деньги, поэтому отдельно она считается, только если
-- не привязана к оплате бота (sik_money.receipt_id, sik_payments.receipt_id) или к оплате CRM (crm_receipt_links).
-- Пара «квитанция ↔ оплата CRM» с тем же телефоном и той же суммой (до 45 дней) связывается сама, если пара
-- однозначна; остальные владелец сверяет на дашборде. У связанной пары дата — более ранняя из двух: в CRM платёж
-- часто вносили позже, чем выдали квитанцию.
-- Расходы: 10% операторов (operator_commissions) и 20% учителей (sik_teacher_commissions) — начисленное за месяц;
-- реклама и план выручки — вручную (crm_month_money). Доступ: руководитель или сотрудник с разделом «money».

-- Руководитель или Google-сотрудник с этим разделом. Прежние входы без руководителя (админы из Telegram) — нет.
create or replace function public.crm_can_manage(p_section text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select coalesce(public.crm_is_manager(), false)
    or exists (select 1 from public.crm_staff s where s.user_id = auth.uid() and s.status = 'approved' and p_section = any (s.sections));
$$;
revoke all on function public.crm_can_manage(text) from public, anon;
grant execute on function public.crm_can_manage(text) to authenticated;

-- Способ оплаты у платежа CRM: его выбирают при вводе платежа в карточке ученика.
alter table public.student_payments add column if not exists method text;
do $$ begin
  alter table public.student_payments add constraint student_payments_method_check
    check (method is null or method in ('cash', 'card', 'click', 'payme', 'transfer'));
exception when duplicate_object then null;
end $$;

-- План выручки и расходы на рекламу за месяц — вводит руководитель.
create table if not exists public.crm_month_money (
  month date primary key check (month = date_trunc('month', month)::date),
  revenue_plan bigint check (revenue_plan is null or revenue_plan between 0 and 100000000000),
  ads_spend bigint check (ads_spend is null or ads_spend between 0 and 100000000000),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.crm_month_money enable row level security;
revoke all on public.crm_month_money from anon, authenticated;

-- Квитанция и оплата CRM — одни и те же деньги (auto — связала база, manual — руководитель, rejected — руководитель
-- сказал «это разные деньги», такую пару база больше не связывает). Без внешнего ключа на платёж: ученик уходит в
-- архив вместе с платежами (deleted_custom_records.related), и связь должна пережить архив и возврат.
create table if not exists public.crm_receipt_links (
  receipt_id uuid not null references public.kv_receipts(id) on delete cascade,
  payment_id uuid not null,
  how text not null default 'manual' check (how in ('auto', 'manual', 'rejected')),
  created_at timestamptz not null default now(),
  created_by uuid,
  primary key (receipt_id, payment_id)
);
create index if not exists crm_receipt_links_payment_idx on public.crm_receipt_links (payment_id);
alter table public.crm_receipt_links enable row level security;
revoke all on public.crm_receipt_links from anon, authenticated;

create or replace function crm_private.phone9(p text)
returns text language sql immutable set search_path = ''
as $$
  select case when length(d) >= 9 then right(d, 9) end from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x;
$$;

create or replace function crm_private.receipt_method(p text)
returns text language sql immutable set search_path = ''
as $$
  select case p when 'Naqd' then 'cash' when 'Karta' then 'card' when 'Click' then 'click' when 'Payme' then 'payme'
    when 'Bank oʻtkazmasi' then 'transfer' else 'unknown' end;
$$;

-- Все деньги одной таблицей: источник, дата, сумма (возврат — с минусом), способ, направление, кто.
-- Направления: course — обучение, trial — пробные уроки, other — другое.
create or replace function crm_private.money_items()
returns table (src text, ref text, at timestamptz, amount bigint, method text, direction text, who text, phone9 text,
  note text, receipt_no integer, linked boolean)
language sql stable security definer set search_path = ''
as $$
  with links as (
    select l.receipt_id, l.payment_id from public.crm_receipt_links l where l.how <> 'rejected'
  ), crm as (
    select p.id, p.paid_at, p.amount, p.method, p.note, p.cancelled_at, r.values as v
    from public.student_payments p left join public.custom_records r on r.id = p.record_id
    union all
    select (e->>'id')::uuid, (e->>'paid_at')::timestamptz, (e->>'amount')::bigint, e->>'method', e->>'note',
      nullif(e->>'cancelled_at', '')::timestamptz, d.values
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
    exists (select 1 from links l where l.payment_id = c.id)
  from crm c where c.cancelled_at is null
  union all
  select 'bot', m.id::text, m.created_at, m.amount,
    case when m.kind = 'refund' then 'refund' when m.kind = 'cash' or sp.method = 'cash' then 'cash' else 'card' end,
    case when sp.purpose = 'trial' then 'trial' else 'course' end,
    coalesce(nullif(btrim(ch.name), ''), nullif(btrim(par.parent_name), ''), nullif(btrim(par.tg_name), ''), ''),
    crm_private.phone9(par.phone), m.note, k.number, m.receipt_id is not null
  from public.sik_money m
  left join public.sik_payments sp on sp.id = m.payment_id
  left join public.sik_children ch on ch.id = m.child_id
  left join public.sik_parents par on par.telegram_id = m.parent_id
  left join public.kv_receipts k on k.id = m.receipt_id
  where (m.kind in ('payment', 'cash') and m.amount > 0) or (m.kind = 'refund' and m.amount < 0)
  union all
  select 'payme', o.id::text, o.paid_at, (o.amount_tiyin / 100)::bigint, 'payme',
    case when o.kind = 'booking' then 'trial' else 'course' end,
    coalesce(nullif(btrim(o.child_name), ''), nullif(btrim(o.parent_name), ''), ''), crm_private.phone9(o.parent_phone), o.title, null::integer, false
  from public.payme_orders o where o.paid_at is not null and o.status in ('paid', 'refunded')
  union all
  select 'payme', o.id::text || ':refund', o.cancelled_at, -(o.amount_tiyin / 100)::bigint, 'refund',
    case when o.kind = 'booking' then 'trial' else 'course' end,
    coalesce(nullif(btrim(o.child_name), ''), nullif(btrim(o.parent_name), ''), ''), crm_private.phone9(o.parent_phone), o.title, null::integer, false
  from public.payme_orders o where o.status = 'refunded' and o.paid_at is not null and o.cancelled_at is not null
  union all
  select 'receipt', k.id::text, k.paid_at, k.amount, crm_private.receipt_method(k.method),
    case when k.purpose = 'Sinov mashgʻuloti' then 'trial' when k.purpose = 'Boshqa' then 'other' else 'course' end,
    coalesce(nullif(btrim(k.child_name), ''), btrim(k.payer_name)), crm_private.phone9(k.phone),
    coalesce(k.purpose_other, k.purpose), k.number, false
  from public.kv_receipts k
  where k.status = 'active'
    and not exists (select 1 from public.sik_money m where m.receipt_id = k.id)
    and not exists (select 1 from public.sik_payments p where p.receipt_id = k.id)
    and not exists (select 1 from links l where l.receipt_id = k.id);
$$;

-- Однозначные пары «квитанция ↔ оплата CRM»: тот же телефон, та же сумма, не дальше 45 дней, и у каждой стороны
-- ровно один кандидат. Квитанцию или платёж, о которых руководитель уже решал (любая строка связи), не трогаем.
create or replace function crm_private.money_autolink()
returns integer language plpgsql volatile security definer set search_path = ''
as $$
declare v_count integer;
begin
  with k as (
    select k.id, k.paid_at, k.amount, crm_private.phone9(k.phone) as ph
    from public.kv_receipts k
    where k.status = 'active'
      and not exists (select 1 from public.sik_money m where m.receipt_id = k.id)
      and not exists (select 1 from public.sik_payments p where p.receipt_id = k.id)
      and not exists (select 1 from public.crm_receipt_links l where l.receipt_id = k.id)
  ), p as (
    select p.id, p.paid_at, p.amount, crm_private.phone9(r.values->>'Телефон') as ph
    from public.student_payments p join public.custom_records r on r.id = p.record_id
    where p.cancelled_at is null and not exists (select 1 from public.crm_receipt_links l where l.payment_id = p.id)
  ), pairs as (
    select k.id as rid, p.id as pid from k join p on p.ph = k.ph and p.amount = k.amount
    where k.ph is not null and abs(extract(epoch from p.paid_at - k.paid_at)) <= 45 * 86400
  ), uniq as (
    select rid, pid from pairs
    where rid in (select rid from pairs group by rid having count(*) = 1)
      and pid in (select pid from pairs group by pid having count(*) = 1)
  )
  insert into public.crm_receipt_links (receipt_id, payment_id, how)
  select rid, pid, 'auto' from uniq
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function crm_private.phone9(text) from public, anon, authenticated;
revoke all on function crm_private.receipt_method(text) from public, anon, authenticated;
revoke all on function crm_private.money_items() from public, anon, authenticated;
revoke all on function crm_private.money_autolink() from public, anon, authenticated;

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

create or replace function public.crm_money_set_month(p_month date, p_plan bigint, p_ads bigint)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.crm_can_manage('money') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if p_month is null or coalesce(p_plan, 0) < 0 or coalesce(p_ads, 0) < 0
    or coalesce(p_plan, 0) > 100000000000 or coalesce(p_ads, 0) > 100000000000 then
    return jsonb_build_object('ok', false, 'error', 'bad_value');
  end if;
  insert into public.crm_month_money (month, revenue_plan, ads_spend, updated_at, updated_by)
  values (date_trunc('month', p_month)::date, p_plan, p_ads, now(), auth.uid())
  on conflict (month) do update set revenue_plan = excluded.revenue_plan, ads_spend = excluded.ads_spend,
    updated_at = now(), updated_by = auth.uid();
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.crm_money_set_month(date, bigint, bigint) from public, anon;
grant execute on function public.crm_money_set_month(date, bigint, bigint) to authenticated;

-- «Это одна оплата» (p_link = true) или «Это разные деньги» (false) для квитанции и платежа CRM.
create or replace function public.crm_receipt_link(p_receipt uuid, p_payment uuid, p_link boolean)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.crm_can_manage('money') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if not exists (select 1 from public.kv_receipts k where k.id = p_receipt and k.status = 'active') then
    return jsonb_build_object('ok', false, 'error', 'receipt');
  end if;
  if p_link and not exists (select 1 from public.student_payments p where p.id = p_payment and p.cancelled_at is null) then
    return jsonb_build_object('ok', false, 'error', 'payment');
  end if;
  insert into public.crm_receipt_links (receipt_id, payment_id, how, created_by)
  values (p_receipt, p_payment, case when p_link then 'manual' else 'rejected' end, auth.uid())
  on conflict (receipt_id, payment_id) do update set how = excluded.how, created_by = excluded.created_by, created_at = now();
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.crm_receipt_link(uuid, uuid, boolean) from public, anon;
grant execute on function public.crm_receipt_link(uuid, uuid, boolean) to authenticated;

-- «Вакансии»: журнал звонков кандидатам. candidate — тот же uid, что в CRM: «m:<meta_lead_id>» (meta_admin_leads)
-- или «c:<id записи>» (вкладка «Вакансии Facebook»). Этап кандидата CRM пишет туда же, где он хранится и раньше.
create table if not exists public.hr_calls (
  id bigint generated always as identity primary key,
  candidate text not null check (candidate ~ '^[mc]:.{1,140}$'),
  result text not null check (result in ('no_answer', 'callback', 'interview', 'no_show', 'hired', 'not_fit', 'refused', 'wrong_number')),
  stage text check (stage is null or stage in ('new', 'contacted', 'interview', 'hired', 'rejected')),
  next_at timestamptz,
  reasons text[] not null default '{}',
  note text check (note is null or char_length(note) <= 600),
  created_by uuid default auth.uid(),
  created_by_name text check (created_by_name is null or char_length(created_by_name) <= 120),
  created_at timestamptz not null default now()
);
create index if not exists hr_calls_candidate_idx on public.hr_calls (candidate, created_at desc);
alter table public.hr_calls enable row level security;
revoke all on public.hr_calls from anon, authenticated;
grant select, insert on public.hr_calls to authenticated;
drop policy if exists hr_calls_select on public.hr_calls;
create policy hr_calls_select on public.hr_calls for select to authenticated using (public.crm_can_manage('vacancies'));
drop policy if exists hr_calls_insert on public.hr_calls;
create policy hr_calls_insert on public.hr_calls for insert to authenticated
  with check (public.crm_can_manage('vacancies') and created_by = auth.uid());
