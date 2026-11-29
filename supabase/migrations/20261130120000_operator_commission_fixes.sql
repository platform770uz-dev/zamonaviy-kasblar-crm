-- Operator panel, the earnings: fixes after an independent review (2026-11-30).
-- 1. A lead that became a student while an operator held it is still his deal: the tick closes such a claim with
--    release_reason = 'student', and the course payment that comes after it used to be nobody's (30 days, as for an
--    archived lead).
-- 2. The phone of the bot keeps every digit of a foreign number, the leads keep the last 9: compare the last 9.
-- 3. A family that studied in the centre before it came to the bot gives no 10% (the owner: old students stay without
--    it), even when the parent opened the bot by an operator's link.
-- 4. The cap of the first month counts only the children who really start: a charged month, a student whose month is
--    about to start, a paid trial that is not settled yet, a trial that was charged. A child that only has a profile
--    (or a bear opened by the family's money) no longer keeps the cap open for the next months of his brother.
-- 5. Money given back takes the 10% back only when the family keeps less of the first month's money than was
--    credited (the money nobody was credited for goes first), and never more than the line itself.
-- 6. «To‘landi» closes only the sum the owner saw: with p_expect the payout is refused when the balance changed.

create or replace function public.operator_of_parent(p_parent bigint, p_at timestamptz)
returns table (operator_id bigint, via text) language plpgsql stable security definer set search_path = '' as $$
declare
  v_key text;
  v_source text;
  v_joined timestamptz;
  v_op bigint;
begin
  select right(regexp_replace(coalesce(p.phone_key, ''), '\D', '', 'g'), 9), p.source, p.created_at into v_key, v_source, v_joined
  from public.sik_parents p where p.telegram_id = p_parent;
  if length(coalesce(v_key, '')) <> 9 then v_key := null; end if;
  -- a family that studied in the centre before it came to the bot is nobody's deal
  if v_key is not null and exists (
    select 1 from public.lead_students s join public.custom_records r on r.id = s.record_id
    where s.created_at < coalesce(v_joined, p_at) - interval '14 days'
      and right(regexp_replace(coalesce(r."values"->>'Телефон', ''), '\D', '', 'g'), 9) = v_key) then
    return;
  end if;
  if v_key is not null then
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.released_at is null order by c.taken_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'lead'; return next; return; end if;
    -- the lead became a student while he held it (the tick then closes the claim): the first month is still his deal
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.release_reason = 'student'
      and c.released_at >= p_at - interval '30 days' and c.released_at <= p_at
    order by c.released_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'lead'; return next; return; end if;
  end if;
  if coalesce(v_source, '') ~ '^op[0-9]{5,15}$' then
    v_op := substr(v_source, 3)::bigint;
    if exists (select 1 from public.skript_operatorlar o where o.chat_id = v_op and o.holat = 'faol') then
      operator_id := v_op; via := 'link'; return next; return;
    end if;
  end if;
  if v_key is not null then
    select c.operator_id into v_op from public.operator_lead_claims c
    where c.phone_key = v_key and c.release_reason = 'archived' and c.last_call_at is not null
      and c.last_call_at >= p_at - interval '30 days' and c.last_call_at <= p_at
    order by c.last_call_at desc limit 1;
    if v_op is not null then operator_id := v_op; via := 'archive'; return next; return; end if;
  end if;
  return;
end $$;

-- The so'm of a family the 10% is taken from at most. For each child that really starts: the trial, when it was
-- charged on its own (the course was not bought within 48 hours), plus the first month — the month the owner
-- charged, or the course price with the running season discount for a student whose month has not started yet and
-- for a paid trial that is not settled yet. When no child counts yet (the money came before the day was chosen),
-- the course price with the discount.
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
  select coalesce(sum(coalesce(t.trial, 0) + case
      when m.first_month is not null then m.first_month
      when c.status = 'student' then v_offer
      when t.trial is null and exists (
        select 1 from public.sik_bookings b
        where b.child_id = c.id and b.status in ('paid', 'attended', 'no_show', 'converted') and coalesce(b.paid_amount, 0) > 0) then v_offer
      else 0 end), 0)
  into v_cap
  from public.sik_children c
  left join lateral (
    select abs(x.amount) as first_month from public.sik_money x
    where x.child_id = c.id and x.kind = 'month' order by x.created_at, x.id limit 1) m on true
  left join lateral (
    select nullif(sum(abs(x.amount)), 0) as trial from public.sik_money x
    where x.child_id = c.id and x.kind = 'trial') t on true
  where c.parent_id = p_parent;
  if coalesce(v_cap, 0) > 0 then return v_cap; end if;
  return v_offer;
end $$;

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
  v_credited bigint;
  v_payer text;
  r record;
begin
  begin
    if not ((new.kind in ('payment', 'cash') and new.amount > 0) or (new.kind in ('refund', 'adjust') and new.amount < 0)) then return new; end if;
    select coalesce((s.value->>'live')::boolean, false) into v_live from public.operator_settings s where s.key = 'profile';
    if not coalesce(v_live, false) then return new; end if;
    perform pg_advisory_xact_lock(7426001, (new.parent_id % 2147483647)::integer);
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
      -- Money left the family. What was credited is taken back only when the family keeps less of the first month's
      -- money than was credited — the money nobody was credited for goes first — and never more than this line.
      select coalesce(sum(c.base), 0) into v_credited from public.operator_commissions c
      where c.parent_id = new.parent_id and c.kind in ('payment', 'reversal');
      v_left := least(-new.amount, greatest(0, v_credited - least(greatest(v_before + new.amount, 0), v_cap)));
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

-- The owner paid an operator: every unpaid row of his becomes paid by one payout. p_expect = the sum the owner saw;
-- when the balance changed meanwhile, nothing is paid and the answer says so.
drop function if exists public.operator_pay_out(bigint, bigint, text);
create or replace function public.operator_pay_out(p_operator bigint, p_by bigint, p_note text, p_expect bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ids bigint[];
  v_amount bigint;
  v_rows integer;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(7426002, (p_operator % 2147483647)::integer);
  select array_agg(c.id), coalesce(sum(c.amount), 0), count(*) into v_ids, v_amount, v_rows
  from public.operator_commissions c where c.operator_id = p_operator and c.payout_id is null;
  if v_rows = 0 or v_amount <= 0 then return jsonb_build_object('ok', false, 'error', 'nothing', 'amount', v_amount); end if;
  if p_expect is not null and v_amount <> p_expect then return jsonb_build_object('ok', false, 'error', 'balance_changed', 'amount', v_amount); end if;
  insert into public.operator_payouts (operator_id, amount, rows, paid_by, note)
  values (p_operator, v_amount, v_rows, p_by, nullif(left(coalesce(p_note, ''), 200), '')) returning id into v_id;
  update public.operator_commissions set payout_id = v_id where id = any(v_ids) and payout_id is null;
  return jsonb_build_object('ok', true, 'payout', v_id, 'amount', v_amount, 'rows', v_rows);
end $$;
revoke all on function public.operator_pay_out(bigint, bigint, text, bigint) from public, anon, authenticated;
grant execute on function public.operator_pay_out(bigint, bigint, text, bigint) to service_role;
