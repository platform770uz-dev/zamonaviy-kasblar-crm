-- Super Intellekt Kids, the teacher's profile: fixes after an independent review (2026-11-30).
-- 1. The family lock is the first thing the trigger does: a money line that races with the family's first month with
--    a teacher now waits for it and is counted.
-- 2. A paid trial that is neither converted nor charged yet is held back (as sik-lite holds it, trialHolds): a
--    brother's trial money no longer pays a student's month for two days and then comes back as «pul qaytarildi».
-- 3. «To‘landi» closes only the sum the owner saw: with p_expect the payout is refused when the balance changed.

create or replace function public.sik_teacher_sync_family(p_parent bigint, p_money bigint)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_debt bigint;
  v_uncovered bigint;
  v_target bigint;
  v_credit bigint;
  v_rows integer := 0;
  r record;
begin
  perform pg_advisory_xact_lock(7426003, (p_parent % 2147483647)::integer);
  -- what the family owes: its balance below zero, with the paid trials that are not settled yet held back
  select greatest(0,
      coalesce((select sum(b.paid_amount) from public.sik_bookings b
        where b.parent_id = p_parent and b.status in ('paid', 'attended', 'no_show') and coalesce(b.paid_amount, 0) > 0
          and not exists (select 1 from public.sik_money x where x.ref = 'trial:' || b.id::text)), 0)
    - coalesce((select sum(m.amount) from public.sik_money m where m.parent_id = p_parent), 0))
  into v_debt;
  for r in
    select m.id as money_id, -m.amount as price, t.id as month_id, t.covered, t.credited, t.pct, t.teacher_id, t.child_id, t.child_name
    from public.sik_money m left join public.sik_teacher_months t on t.money_id = m.id
    where m.parent_id = p_parent and m.kind = 'month' and m.amount < 0
    order by m.created_at desc, m.id desc
  loop
    v_uncovered := least(v_debt, r.price);
    v_debt := v_debt - v_uncovered;
    if r.month_id is null then continue; end if;
    v_target := r.price - v_uncovered;
    if v_target = r.covered then continue; end if;
    v_credit := round(v_target * r.pct / 100.0);
    insert into public.sik_teacher_commissions (teacher_id, child_id, parent_id, month_id, money_id, kind, base, pct, amount, child_name)
    values (r.teacher_id, r.child_id, p_parent, r.month_id, p_money,
      case when v_target < r.covered then 'reversal' when p_money = r.money_id then 'month' else 'paid' end,
      v_target - r.covered, r.pct, v_credit - r.credited, r.child_name);
    update public.sik_teacher_months set covered = v_target, credited = v_credit where id = r.month_id;
    v_rows := v_rows + 1;
  end loop;
  return v_rows;
end $$;

create or replace function public.sik_money_teacher_share()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_teacher bigint;
  v_name text;
begin
  begin
    -- first the family lock: a line of the same family written at the same moment waits and sees this one
    perform pg_advisory_xact_lock(7426003, (new.parent_id % 2147483647)::integer);
    if new.kind = 'month' and new.amount < 0 and new.child_id is not null then
      select s.teacher_id into v_teacher from public.sik_teacher_students s
      where s.child_id = new.child_id
        and exists (select 1 from public.sik_staff f where f.telegram_id = s.teacher_id and f.status = 'active');
      if v_teacher is not null then
        select left(c.name, 80) into v_name from public.sik_children c where c.id = new.child_id;
        insert into public.sik_teacher_months (money_id, parent_id, child_id, child_name, teacher_id, pct, amount, created_at)
        values (new.id, new.parent_id, new.child_id, v_name, v_teacher, public.sik_teacher_pct(), -new.amount, new.created_at)
        on conflict (money_id) do nothing;
      end if;
    end if;
    if exists (select 1 from public.sik_teacher_months t where t.parent_id = new.parent_id) then
      perform public.sik_teacher_sync_family(new.parent_id, new.id);
    end if;
  exception when others then
    raise warning 'teacher share skipped: %', sqlerrm;
  end;
  return new;
end $$;

drop function if exists public.sik_teacher_pay_out(bigint, bigint, text);
create or replace function public.sik_teacher_pay_out(p_teacher bigint, p_by bigint, p_note text, p_expect bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ids bigint[];
  v_amount bigint;
  v_rows integer;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(7426004, (p_teacher % 2147483647)::integer);
  select array_agg(c.id), coalesce(sum(c.amount), 0), count(*) into v_ids, v_amount, v_rows
  from public.sik_teacher_commissions c where c.teacher_id = p_teacher and c.payout_id is null;
  if v_rows = 0 or v_amount <= 0 then return jsonb_build_object('ok', false, 'error', 'nothing', 'amount', v_amount); end if;
  if p_expect is not null and v_amount <> p_expect then return jsonb_build_object('ok', false, 'error', 'balance_changed', 'amount', v_amount); end if;
  insert into public.sik_teacher_payouts (teacher_id, amount, rows, paid_by, note)
  values (p_teacher, v_amount, v_rows, p_by, nullif(left(coalesce(p_note, ''), 200), '')) returning id into v_id;
  update public.sik_teacher_commissions set payout_id = v_id where id = any(v_ids) and payout_id is null;
  return jsonb_build_object('ok', true, 'payout', v_id, 'amount', v_amount, 'rows', v_rows);
end $$;
revoke all on function public.sik_teacher_pay_out(bigint, bigint, text, bigint) from public, anon, authenticated;
grant execute on function public.sik_teacher_pay_out(bigint, bigint, text, bigint) to service_role;
