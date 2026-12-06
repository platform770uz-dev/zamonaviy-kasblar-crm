-- ИИ-помощник в CRM (решения владельца, опрос 2026-12-06): первая версия только записывает оплаты; пользуется только
-- владелец; понимает скриншоты; ничего не пишет без «Подтвердить». Помощник (функция crm-assistant) находит ученика,
-- готовит квитанцию и новые тексты карточки во вкладке «Ученики блогинг-курса» и сохраняет это как предложение.
-- Владелец жмёт «Подтвердить» → crm_ai_apply_payment выписывает квитанцию и меняет карточку одной транзакцией.
-- Все три таблицы — только service role: их читает и пишет только функция crm-assistant.

create table if not exists public.crm_ai_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);
create index if not exists crm_ai_threads_user_open on public.crm_ai_threads (user_id, updated_at desc) where closed_at is null;
comment on table public.crm_ai_threads is 'ИИ-помощник CRM: разговоры владельца. closed_at — нажал «Новый чат». Только service role (функция crm-assistant).';

create table if not exists public.crm_ai_messages (
  id bigint generated always as identity primary key,
  thread_id uuid not null references public.crm_ai_threads(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content jsonb not null,
  shown jsonb,
  created_at timestamptz not null default now()
);
create index if not exists crm_ai_messages_thread on public.crm_ai_messages (thread_id, id);
comment on table public.crm_ai_messages is 'ИИ-помощник CRM: сообщения разговора в формате Anthropic Messages API (content — блоки text, image, tool_use, tool_result). shown — что видит страница: {text, images, actions}; у служебных шагов (вызовы инструментов, заметки [CRM]) — null. Только service role.';

create table if not exists public.crm_ai_actions (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.crm_ai_threads(id) on delete cascade,
  user_id uuid not null,
  kind text not null check (kind in ('payment')),
  status text not null default 'proposed' check (status in ('proposed', 'done', 'cancelled', 'failed')),
  payload jsonb not null,
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists crm_ai_actions_thread on public.crm_ai_actions (thread_id, created_at);
comment on table public.crm_ai_actions is 'ИИ-помощник CRM: предложения помощника. payment — квитанция (payload.receipt) и новые тексты полей карточки ученика (payload.record_id; card_before — поля при предложении, card_after — новые тексты, {N} — место номера квитанции). proposed → done (crm_ai_apply_payment) | cancelled | failed (error). Только service role.';

alter table public.crm_ai_threads enable row level security;
alter table public.crm_ai_messages enable row level security;
alter table public.crm_ai_actions enable row level security;
revoke all on public.crm_ai_threads, public.crm_ai_messages, public.crm_ai_actions from anon, authenticated;

-- «Подтвердить»: квитанция и карточка ученика — одной транзакцией, ошибка в любой части не оставляет ничего.
-- Квитанцию выписывает kv_create_receipt (та же нумерация и код проверки, что в Kvitansiya) от имени того, кто
-- подтвердил: в request.jwt.claims кладём sub = user_id предложения, поэтому created_by — владелец, а в «Поступлениях»
-- в «кто внёс» видно его Google-аккаунт. Карточку меняем, только если её поля не трогали с момента предложения
-- (card_before), иначе card_changed — помощник подготовит заново. {N} в новых текстах заменяется номером квитанции.
create or replace function public.crm_ai_apply_payment(p_action uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.crm_ai_actions;
  v_p jsonb;
  v_r jsonb;
  v_receipt public.kv_receipts;
  v_rec public.custom_records;
  v_key text;
  v_val text;
  v_patch jsonb := '{}'::jsonb;
  v_result jsonb;
begin
  select * into v_action from public.crm_ai_actions where id = p_action for update;
  if not found then raise exception 'action_not_found' using errcode = 'P0002'; end if;
  if v_action.status <> 'proposed' then raise exception 'action_closed:%', v_action.status using errcode = '22023'; end if;
  if v_action.kind <> 'payment' then raise exception 'bad_kind' using errcode = '22023'; end if;
  v_p := v_action.payload;
  v_r := v_p -> 'receipt';

  if nullif(v_p ->> 'record_id', '') is not null then
    -- вкладка «Ученики блогинг-курса»
    select * into v_rec from public.custom_records
     where id = (v_p ->> 'record_id')::uuid and tab_id = '02b7e5fd-d4eb-46d5-a7b9-d969503c8dd4'
     for update;
    if not found then raise exception 'card_not_found' using errcode = 'P0002'; end if;
    for v_key, v_val in select key, value from jsonb_each_text(coalesce(v_p -> 'card_before', '{}'::jsonb)) loop
      if coalesce(v_rec.values ->> v_key, '') is distinct from coalesce(v_val, '') then
        raise exception 'card_changed' using errcode = '40001';
      end if;
    end loop;
  end if;

  -- auth.uid() читает сначала request.jwt.claim.sub, потом request.jwt.claims ->> 'sub' — ставим оба.
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'service_role', 'sub', v_action.user_id)::text, true);
  perform set_config('request.jwt.claim.sub', v_action.user_id::text, true);
  select * into v_receipt from public.kv_create_receipt(
    v_r ->> 'payer_name', v_r ->> 'child_name', v_r ->> 'phone', v_r ->> 'purpose', v_r ->> 'purpose_other',
    (v_r ->> 'amount')::bigint, v_r ->> 'method', null, (v_r ->> 'paid_at')::timestamptz);
  if v_receipt.id is null then raise exception 'receipt_failed'; end if;

  if v_rec.id is not null then
    select coalesce(jsonb_object_agg(key, replace(value, '{N}', v_receipt.number::text)), '{}'::jsonb) into v_patch
      from jsonb_each_text(coalesce(v_p -> 'card_after', '{}'::jsonb));
    update public.custom_records set values = values || v_patch, updated_at = now() where id = v_rec.id;
  end if;

  v_result := jsonb_build_object('receipt_id', v_receipt.id, 'number', v_receipt.number, 'code', v_receipt.code,
    'record_id', v_rec.id, 'card', v_patch);
  update public.crm_ai_actions set status = 'done', result = v_result, error = null, decided_at = now() where id = p_action;
  return v_result;
end;
$$;
revoke all on function public.crm_ai_apply_payment(uuid) from public, anon, authenticated;
grant execute on function public.crm_ai_apply_payment(uuid) to service_role;
comment on function public.crm_ai_apply_payment(uuid) is 'ИИ-помощник CRM: «Подтвердить» у предложения оплаты — квитанция (kv_create_receipt от имени подтвердившего) и новые тексты карточки ученика одной транзакцией. Ошибки: action_not_found, action_closed:<status>, card_not_found, card_changed. Только service role.';
