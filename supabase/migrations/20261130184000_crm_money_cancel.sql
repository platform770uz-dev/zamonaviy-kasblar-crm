-- «Удалить платёж» в списке «Все платежи месяца» (просьба владельца 2026-11-30). Ничего не стирается насовсем:
-- платёж CRM отменяется (cancelled_at — как «✕» в карточке ученика, причина дописывается в заметку), квитанция —
-- тоже (status = cancelled, причина обязательна, как в Kvitansiya; номер остаётся в книге квитанций).
-- Оплаты бота и Payme отсюда не трогаем: деньги бота связаны с балансом семьи и долями операторов и учителей,
-- их исправляют в «Boshqaruv» возвратом или поправкой; квитанцию, выписанную ботом, — тоже там.
create or replace function public.crm_money_cancel(p_src text, p_ref text, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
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
       set cancelled_at = now(),
           note = case when v_reason is null then note else left(coalesce(note || ' · ', '') || 'Удалён: ' || v_reason, 200) end
     where id = v_id and cancelled_at is null;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
    return jsonb_build_object('ok', true);
  end if;
  if v_reason is null or char_length(v_reason) < 3 then return jsonb_build_object('ok', false, 'error', 'reason'); end if;
  if exists (select 1 from public.sik_money m where m.receipt_id = v_id)
     or exists (select 1 from public.sik_payments p where p.receipt_id = v_id) then
    return jsonb_build_object('ok', false, 'error', 'bot_receipt');
  end if;
  update public.kv_receipts
     set status = 'cancelled', cancel_reason = left(v_reason, 500), cancelled_at = now(), cancelled_by = auth.uid()
   where id = v_id and status = 'active';
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.crm_money_cancel(text, text, text) from public, anon;
grant execute on function public.crm_money_cancel(text, text, text) to authenticated;
