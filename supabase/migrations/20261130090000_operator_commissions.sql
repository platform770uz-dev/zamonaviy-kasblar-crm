-- Operator panel, the earnings balance (owner, 2026-11-30; rules from the survey of 2026-11-29).
-- An operator earns 10% of the money a family really paid in the Super Intellekt Kids bot, once, up to the price of
-- the first month of each child: the trial lesson's 99 000 gives 10% at once, the course gives 10% of what is paid on
-- top. A family belongs to the operator who holds its lead when the owner confirms the payment (matched by the
-- phone), or whose personal link the parent used (@SuperIntellektBot ?start=op<telegram id>), or — when the lead is
-- archived — who called it last, at most 30 days before. Money given back takes the 10% back.
-- Counted only while the panel is on (operator_settings.profile.live): nothing is credited for earlier payments.
-- Only the service role works with these tables and functions.

create table if not exists public.operator_payouts (
  id bigint generated always as identity primary key,
  operator_id bigint not null,
  amount bigint not null,
  rows integer not null default 0,
  paid_at timestamptz not null default now(),
  paid_by bigint,
  note text
);
comment on table public.operator_payouts is 'Operator panel: the owner marked that he paid an operator his earned so''m (all the rows of operator_commissions not paid before).';
alter table public.operator_payouts enable row level security;
revoke all on table public.operator_payouts from anon, authenticated;

create table if not exists public.operator_commissions (
  id bigint generated always as identity primary key,
  operator_id bigint not null,
  parent_id bigint,
  money_id bigint,
  kind text not null check (kind in ('payment', 'reversal', 'manual')),
  base bigint not null,
  pct integer not null default 10,
  amount bigint not null,
  via text,
  payer text,
  note text,
  created_at timestamptz not null default now(),
  created_by bigint,
  notified_at timestamptz,
  payout_id bigint references public.operator_payouts(id)
);
comment on table public.operator_commissions is 'Operator panel: what an operator earned. payment = 10% of a family''s confirmed payment (base = the part of it within the first month''s price); reversal = money given back (negative); manual = added by the owner.';
comment on column public.operator_commissions.money_id is 'The line of sik_money (the family''s so''m ledger) this row comes from.';
comment on column public.operator_commissions.via is 'How the family was matched to the operator: lead = he holds its lead; link = his personal link; archive = his archived lead, called at most 30 days before; refund; owner.';
create unique index if not exists operator_commissions_money on public.operator_commissions (money_id, operator_id) where money_id is not null;
create index if not exists operator_commissions_operator on public.operator_commissions (operator_id, created_at desc);
create index if not exists operator_commissions_parent on public.operator_commissions (parent_id);
alter table public.operator_commissions enable row level security;
revoke all on table public.operator_commissions from anon, authenticated;

-- Whose family it is at a given moment. Nobody: no row.
create or replace function public.operator_of_parent(p_parent bigint, p_at timestamptz)
returns table (operator_id bigint, via text) language plpgsql stable security definer set search_path = '' as $$
declare
  v_key text;
  v_source text;
  v_op bigint;
begin
  select p.phone_key, p.source into v_key, v_source from public.sik_parents p where p.telegram_id = p_parent;
  if coalesce(v_key, '') <> '' then
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.released_at is null order by c.taken_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'lead'; return next; return; end if;
  end if;
  if coalesce(v_source, '') ~ '^op[0-9]{5,15}$' then
    v_op := substr(v_source, 3)::bigint;
    if exists (select 1 from public.skript_operatorlar o where o.chat_id = v_op and o.holat = 'faol') then
      operator_id := v_op; via := 'link'; return next; return;
    end if;
  end if;
  if coalesce(v_key, '') <> '' then
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.release_reason = 'archived' and c.last_call_at is not null
      and c.last_call_at >= p_at - interval '30 days' and c.last_call_at <= p_at
    order by c.last_call_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'archive'; return next; return; end if;
  end if;
  return;
end $$;

-- The so'm of a family the 10% is taken from at most: the price of the first month for each of its children — the
-- month the owner really charged, or the course price with the running season discount (what the bot offers now).
-- A child counts once it has Super Ayiq or is a student, or was added in the last 14 days (about to start).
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
  return greatest(coalesce(v_cap, 0), v_offer);
end $$;

-- Every line of the families' so'm ledger passes here. A confirmed payment (card or cash) credits its operator; money
-- given back (a refund or a minus correction) takes back what was credited for it. A mistake here must never stop
-- the payment itself, so the function swallows its own errors.
create or replace function public.sik_money_operator_commission()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_live boolean;
  v_op bigint;
  v_via text;
  v_cap bigint;
  v_before bigint;
  v_base bigint;
  v_left bigint;
  v_take bigint;
  v_payer text;
  r record;
begin
  begin
    if not ((new.kind in ('payment', 'cash') and new.amount > 0) or (new.kind in ('refund', 'adjust') and new.amount < 0)) then return new; end if;
    select coalesce((s.value->>'live')::boolean, false) into v_live from public.operator_settings s where s.key = 'profile';
    if not coalesce(v_live, false) then return new; end if;
    -- the family's real money so far, without this line
    select coalesce(sum(m.amount), 0) into v_before from public.sik_money m
    where m.parent_id = new.parent_id and m.id <> new.id
      and (m.kind in ('payment', 'cash') or (m.kind in ('refund', 'adjust') and m.amount < 0));
    v_before := greatest(v_before, 0);
    v_cap := public.operator_first_month_cap(new.parent_id, new.created_at);
    select left(coalesce(nullif(p.parent_name, ''), p.tg_name, ''), 80) into v_payer from public.sik_parents p where p.telegram_id = new.parent_id;
    if new.amount > 0 then
      select o.operator_id, o.via into v_op, v_via from public.operator_of_parent(new.parent_id, new.created_at) o;
      if v_op is null then return new; end if;
      -- an owner works leads without the 10%
      if exists (select 1 from public.tg_chatlar t where t.chat_id = v_op and t.rol = 'owner') then return new; end if;
      v_base := least(v_before + new.amount, v_cap) - least(v_before, v_cap);
      if v_base > 0 then
        insert into public.operator_commissions (operator_id, parent_id, money_id, kind, base, pct, amount, via, payer)
        values (v_op, new.parent_id, new.id, 'payment', v_base, 10, round(v_base * 0.10), v_via, nullif(v_payer, ''));
      end if;
    else
      -- the part of the first month's money that left the family, but not more than was credited
      v_left := least(v_before, v_cap) - least(greatest(v_before + new.amount, 0), v_cap);
      for r in
        select c.operator_id, sum(c.base) as credited, max(c.id) as last_id from public.operator_commissions c
        where c.parent_id = new.parent_id and c.kind in ('payment', 'reversal')
        group by c.operator_id having sum(c.base) > 0 order by max(c.id) desc
      loop
        exit when v_left <= 0;
        v_take := least(v_left, r.credited);
        insert into public.operator_commissions (operator_id, parent_id, money_id, kind, base, pct, amount, via, payer, note)
        values (r.operator_id, new.parent_id, new.id, 'reversal', -v_take, 10, -round(v_take * 0.10), 'refund', nullif(v_payer, ''), nullif(left(coalesce(new.note, ''), 120), ''));
        v_left := v_left - v_take;
      end loop;
    end if;
  exception when others then
    raise warning 'operator commission skipped: %', sqlerrm;
  end;
  return new;
end $$;
drop trigger if exists sik_money_operator_commission on public.sik_money;
create trigger sik_money_operator_commission after insert on public.sik_money
  for each row execute function public.sik_money_operator_commission();

-- The owner paid an operator: every unpaid row of his becomes paid by one payout.
create or replace function public.operator_pay_out(p_operator bigint, p_by bigint, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ids bigint[];
  v_amount bigint;
  v_rows integer;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(7426002, (p_operator % 2147483647)::integer);
  -- exactly the rows counted now: a row credited a moment later waits for the next payout
  select array_agg(c.id), coalesce(sum(c.amount), 0), count(*) into v_ids, v_amount, v_rows
  from public.operator_commissions c where c.operator_id = p_operator and c.payout_id is null;
  if v_rows = 0 or v_amount <= 0 then return jsonb_build_object('ok', false, 'error', 'nothing', 'amount', v_amount); end if;
  insert into public.operator_payouts (operator_id, amount, rows, paid_by, note)
  values (p_operator, v_amount, v_rows, p_by, nullif(left(coalesce(p_note, ''), 200), '')) returning id into v_id;
  update public.operator_commissions set payout_id = v_id where id = any(v_ids) and payout_id is null;
  return jsonb_build_object('ok', true, 'payout', v_id, 'amount', v_amount, 'rows', v_rows);
end $$;

revoke all on function public.operator_of_parent(bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.operator_first_month_cap(bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.sik_money_operator_commission() from public, anon, authenticated;
revoke all on function public.operator_pay_out(bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.operator_of_parent(bigint, timestamptz) to service_role;
grant execute on function public.operator_first_month_cap(bigint, timestamptz) to service_role;
grant execute on function public.operator_pay_out(bigint, bigint, text) to service_role;
