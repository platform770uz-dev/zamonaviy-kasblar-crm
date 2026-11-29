-- Super Intellekt Kids: the teacher's profile (owner, 2026-11-30: a teacher gets 20% from each of his students, sees
-- the same kind of balance as an operator, and sees his students).
-- A teacher (sik_staff) earns a share — 20% unless sik_settings.teacher.pct says otherwise — of every month of the
-- course of the students the owner assigned to him. A month is the line «O‘qish oyi» the owner starts in «Boshqaruv»
-- (sik_money.kind = 'month'). The share reaches the teacher's balance only for the part of the month the family has
-- really paid: a month started on credit waits until the parents pay, and money given back takes the share back.
-- The owner pays the balance out and marks it «To‘landi».
-- Only the service role works with these tables and functions (the Edge Function sik-teacher).

create table if not exists public.sik_teacher_students (
  child_id uuid primary key references public.sik_children(id) on delete cascade,
  teacher_id bigint not null,
  since timestamptz not null default now(),
  set_by bigint
);
comment on table public.sik_teacher_students is 'Super Intellekt Kids: whose student a child is (one teacher per child; the owner assigns).';
create index if not exists sik_teacher_students_teacher on public.sik_teacher_students (teacher_id);
alter table public.sik_teacher_students enable row level security;
revoke all on table public.sik_teacher_students from anon, authenticated;

create table if not exists public.sik_teacher_payouts (
  id bigint generated always as identity primary key,
  teacher_id bigint not null,
  amount bigint not null,
  rows integer not null default 0,
  paid_at timestamptz not null default now(),
  paid_by bigint,
  note text
);
comment on table public.sik_teacher_payouts is 'Super Intellekt Kids: the owner marked that he paid a teacher his balance (every row of sik_teacher_commissions not paid before).';
create index if not exists sik_teacher_payouts_teacher on public.sik_teacher_payouts (teacher_id, paid_at desc);
alter table public.sik_teacher_payouts enable row level security;
revoke all on table public.sik_teacher_payouts from anon, authenticated;

create table if not exists public.sik_teacher_months (
  id bigint generated always as identity primary key,
  money_id bigint not null unique,
  parent_id bigint not null,
  child_id uuid not null,
  child_name text,
  teacher_id bigint not null,
  pct integer not null,
  amount bigint not null,
  covered bigint not null default 0,
  credited bigint not null default 0,
  created_at timestamptz not null default now()
);
comment on table public.sik_teacher_months is 'Super Intellekt Kids: a started month of the course of a child who had a teacher then. amount = its price; covered = the part the family''s money covers now; credited = so''m of the teacher''s share credited so far.';
comment on column public.sik_teacher_months.money_id is 'The line of sik_money with kind = month.';
create index if not exists sik_teacher_months_teacher on public.sik_teacher_months (teacher_id, created_at desc);
create index if not exists sik_teacher_months_parent on public.sik_teacher_months (parent_id);
create index if not exists sik_teacher_months_child on public.sik_teacher_months (child_id, created_at desc);
alter table public.sik_teacher_months enable row level security;
revoke all on table public.sik_teacher_months from anon, authenticated;

create table if not exists public.sik_teacher_commissions (
  id bigint generated always as identity primary key,
  teacher_id bigint not null,
  child_id uuid,
  parent_id bigint,
  month_id bigint references public.sik_teacher_months(id),
  money_id bigint,
  kind text not null check (kind in ('month', 'paid', 'reversal', 'manual')),
  base bigint not null,
  pct integer not null,
  amount bigint not null,
  child_name text,
  note text,
  created_at timestamptz not null default now(),
  created_by bigint,
  notified_at timestamptz,
  payout_id bigint references public.sik_teacher_payouts(id)
);
comment on table public.sik_teacher_commissions is 'Super Intellekt Kids: every change of a teacher''s balance. month = a month started and the family had the money; paid = the parents paid a month started on credit; reversal = money went back to the family (negative); manual = the owner''s correction.';
comment on column public.sik_teacher_commissions.money_id is 'The line of sik_money that caused this row: the month itself, a payment or a refund.';
create index if not exists sik_teacher_commissions_teacher on public.sik_teacher_commissions (teacher_id, created_at desc);
create index if not exists sik_teacher_commissions_unsent on public.sik_teacher_commissions (id) where notified_at is null;
alter table public.sik_teacher_commissions enable row level security;
revoke all on table public.sik_teacher_commissions from anon, authenticated;

insert into public.sik_settings (key, value, updated_at) values ('teacher', '{"pct": 20}'::jsonb, now()) on conflict (key) do nothing;

-- The teacher's share in percent: sik_settings.teacher.pct, 1…90, 20 when it is not set.
create or replace function public.sik_teacher_pct()
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case when (s.value->>'pct') ~ '^[0-9]{1,2}$' and (s.value->>'pct')::integer between 1 and 90 then (s.value->>'pct')::integer end
    from public.sik_settings s where s.key = 'teacher'), 20);
$$;

-- Brings the teachers' shares of one family in line with its money. The family's debt (a balance below zero) is laid
-- on its months from the newest back, so the oldest months are the paid ones; each month with a teacher then has a
-- covered part, and the difference with what was counted before becomes a row of sik_teacher_commissions.
-- p_money = the line of sik_money that caused the call. Returns the number of rows written.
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
  select greatest(0, -coalesce(sum(m.amount), 0)) into v_debt from public.sik_money m where m.parent_id = p_parent;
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

-- Every line of the families' so'm ledger passes here. A started month of a child with an active teacher is
-- remembered; then the family's shares are brought in line with its money. A mistake here must never stop the
-- payment or the month itself, so the function swallows its own errors.
create or replace function public.sik_money_teacher_share()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_teacher bigint;
  v_name text;
begin
  begin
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
drop trigger if exists sik_money_teacher_share on public.sik_money;
create trigger sik_money_teacher_share after insert on public.sik_money
  for each row execute function public.sik_money_teacher_share();

-- The four numbers of a teacher's money. p_month_start = the start of the current calendar month.
create or replace function public.sik_teacher_money(p_teachers bigint[], p_month_start timestamptz)
returns table (teacher_id bigint, balance bigint, month bigint, pending bigint, paid bigint)
language sql stable security definer set search_path = '' as $$
  select t.id,
    coalesce((select sum(c.amount) from public.sik_teacher_commissions c where c.teacher_id = t.id and c.payout_id is null), 0)::bigint,
    coalesce((select sum(c.amount) from public.sik_teacher_commissions c where c.teacher_id = t.id and c.created_at >= p_month_start), 0)::bigint,
    coalesce((select sum(round(m.amount * m.pct / 100.0) - m.credited) from public.sik_teacher_months m where m.teacher_id = t.id and m.covered < m.amount), 0)::bigint,
    coalesce((select sum(p.amount) from public.sik_teacher_payouts p where p.teacher_id = t.id), 0)::bigint
  from unnest(p_teachers) as t(id);
$$;

-- The owner paid a teacher: every unpaid row of his becomes paid by one payout.
create or replace function public.sik_teacher_pay_out(p_teacher bigint, p_by bigint, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ids bigint[];
  v_amount bigint;
  v_rows integer;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(7426004, (p_teacher % 2147483647)::integer);
  -- exactly the rows counted now: a row credited a moment later waits for the next payout
  select array_agg(c.id), coalesce(sum(c.amount), 0), count(*) into v_ids, v_amount, v_rows
  from public.sik_teacher_commissions c where c.teacher_id = p_teacher and c.payout_id is null;
  if v_rows = 0 or v_amount <= 0 then return jsonb_build_object('ok', false, 'error', 'nothing', 'amount', v_amount); end if;
  insert into public.sik_teacher_payouts (teacher_id, amount, rows, paid_by, note)
  values (p_teacher, v_amount, v_rows, p_by, nullif(left(coalesce(p_note, ''), 200), '')) returning id into v_id;
  update public.sik_teacher_commissions set payout_id = v_id where id = any(v_ids) and payout_id is null;
  return jsonb_build_object('ok', true, 'payout', v_id, 'amount', v_amount, 'rows', v_rows);
end $$;

revoke all on function public.sik_teacher_pct() from public, anon, authenticated;
revoke all on function public.sik_teacher_sync_family(bigint, bigint) from public, anon, authenticated;
revoke all on function public.sik_money_teacher_share() from public, anon, authenticated;
revoke all on function public.sik_teacher_money(bigint[], timestamptz) from public, anon, authenticated;
revoke all on function public.sik_teacher_pay_out(bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.sik_teacher_pct() to service_role;
grant execute on function public.sik_teacher_sync_family(bigint, bigint) to service_role;
grant execute on function public.sik_teacher_money(bigint[], timestamptz) to service_role;
grant execute on function public.sik_teacher_pay_out(bigint, bigint, text) to service_role;
