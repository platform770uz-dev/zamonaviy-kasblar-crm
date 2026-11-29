-- Operator panel, the earnings: two payments of one family confirmed at the same moment must not both be counted
-- against the same «money so far». The trigger now takes a lock per family before it reads the ledger, so the second
-- payment waits for the first and sees it.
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
