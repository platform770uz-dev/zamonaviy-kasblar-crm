-- A payment of «Obuna» stands in three books: payme_orders, the receipt in Kvitansiya and the family's sik_money.
-- The money report counts it once, as «Payme» (with the number of its receipt).
do $$
declare d text := pg_get_functiondef('crm_private.money_items()'::regprocedure); n text; pair text[];
begin
  n := d;
  foreach pair slice 1 in array array[
    array['where (m.kind in (''payment'', ''cash'') and m.amount > 0) or (m.kind = ''refund'' and m.amount < 0)',
          'where ((m.kind in (''payment'', ''cash'') and m.amount > 0) or (m.kind = ''refund'' and m.amount < 0)) and coalesce(m.ref, '''') !~ ''^payme(-back)?:'''],
    array['o.title, null::integer, false, ''Payme''
  from public.payme_orders o where o.paid_at is not null and o.status in (''paid'', ''refunded'')',
          'o.title, (select k.number from public.kv_receipts k where k.id = o.receipt_id), o.receipt_id is not null, ''Payme''
  from public.payme_orders o where o.paid_at is not null and o.status in (''paid'', ''refunded'')'],
    array['and not exists (select 1 from public.sik_payments p where p.receipt_id = k.id)',
          'and not exists (select 1 from public.sik_payments p where p.receipt_id = k.id)
    and not exists (select 1 from public.payme_orders o where o.receipt_id = k.id)']
  ] loop
    if array_length(string_to_array(n, pair[1]), 1) <> 2 then raise exception 'money_items has changed: %', left(pair[1], 60); end if;
    n := replace(n, pair[1], pair[2]);
  end loop;
  execute n;
end $$;
