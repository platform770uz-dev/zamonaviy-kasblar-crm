-- «Удалить» у платежа, доработка: видно, кто удалил платёж CRM (student_payments.cancelled_by, как у квитанций),
-- и удаляется платёж ученика из архива. Такой платёж лежит в deleted_custom_records.related.payments и тоже
-- считается в поступлениях; отменённым он становится там же, а restore_archived_record вернёт его уже отменённым.
alter table public.student_payments add column if not exists cancelled_by uuid;

create or replace function public.crm_money_cancel(p_src text, p_ref text, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_uid uuid := (select auth.uid());
  v_id uuid;
  v_rows integer;
begin
  if not public.crm_can_manage('money') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if p_src is null or p_src not in ('crm', 'receipt') then return jsonb_build_object('ok', false, 'error', 'not_here'); end if;
  begin
    v_id := p_ref::uuid;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'bad_ref');
  end;
  if p_src = 'crm' then
    update public.student_payments
       set cancelled_at = now(), cancelled_by = v_uid,
           note = case when v_reason is null then note else left(coalesce(note || ' · ', '') || 'Удалён: ' || v_reason, 200) end
     where id = v_id and cancelled_at is null;
    get diagnostics v_rows = row_count;
    if v_rows = 0 and not exists (select 1 from public.student_payments s where s.id = v_id) then
      update public.deleted_custom_records d
         set related = jsonb_set(d.related, '{payments}', coalesce((
           select jsonb_agg(case when x.e->>'id' = v_id::text
               then x.e || jsonb_build_object('cancelled_at', now(), 'cancelled_by', v_uid)
                 || case when v_reason is null then '{}'::jsonb
                    else jsonb_build_object('note', left(coalesce((x.e->>'note') || ' · ', '') || 'Удалён: ' || v_reason, 200)) end
               else x.e end order by x.n)
           from jsonb_array_elements(d.related->'payments') with ordinality x(e, n)), d.related->'payments'))
       where jsonb_typeof(d.related->'payments') = 'array'
         and exists (select 1 from jsonb_array_elements(d.related->'payments') e
                      where e->>'id' = v_id::text and nullif(e->>'cancelled_at', '') is null);
      get diagnostics v_rows = row_count;
    end if;
    if v_rows = 0 then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
    return jsonb_build_object('ok', true);
  end if;
  if v_reason is null or char_length(v_reason) < 3 then return jsonb_build_object('ok', false, 'error', 'reason'); end if;
  if exists (select 1 from public.sik_money m where m.receipt_id = v_id)
     or exists (select 1 from public.sik_payments p where p.receipt_id = v_id) then
    return jsonb_build_object('ok', false, 'error', 'bot_receipt');
  end if;
  update public.kv_receipts
     set status = 'cancelled', cancel_reason = left(v_reason, 500), cancelled_at = now(), cancelled_by = v_uid
   where id = v_id and status = 'active';
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.crm_money_cancel(text, text, text) from public, anon;
grant execute on function public.crm_money_cancel(text, text, text) to authenticated;
