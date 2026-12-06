-- ИИ-помощник CRM: квитанция для «PNG» и «PDF» в чате (просьба владельца 2026-12-06: «хотел скачать эту квитанцию»).
-- Страница рисует квитанцию так же, как Kvitansiya (yba-kvitansiya), поэтому функция отдаёт все её поля и «Qabul qildi»
-- — кто выписал (crm_private.user_label: Google-сотрудник, администратор квитанций, админ из Telegram). Только service role:
-- зовёт функция crm-assistant после проверки, что спрашивает владелец.
create or replace function public.crm_ai_receipt(p_number integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'number', r.number, 'code', r.code, 'paid_at', r.paid_at, 'payer_name', r.payer_name, 'child_name', r.child_name,
    'phone', r.phone, 'purpose', r.purpose, 'purpose_other', r.purpose_other, 'amount', r.amount, 'method', r.method,
    'contract_no', r.contract_no, 'status', r.status, 'received_by', crm_private.user_label(r.created_by))
  from public.kv_receipts r
  where r.number = p_number
  order by r.created_at
  limit 1;
$$;
revoke all on function public.crm_ai_receipt(integer) from public, anon, authenticated;
grant execute on function public.crm_ai_receipt(integer) to service_role;
comment on function public.crm_ai_receipt(integer) is 'ИИ-помощник CRM: квитанция по номеру со всеми полями и received_by (кто выписал) — для PNG и PDF в чате. Только service role.';
