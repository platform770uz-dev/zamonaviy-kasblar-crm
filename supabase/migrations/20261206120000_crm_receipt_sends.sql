-- ИИ-помощник CRM: квитанция родителю в личку (решения владельца 2026-12-06: «только родителю через бот»; бота —
-- в группу курса с приглашением). Кнопка «Отправить родителю» в чате: страница рисует PNG квитанции, функция
-- crm-assistant шлёт его через @SuperIntellektBot всем родителям бота с телефоном из квитанции и пишет сюда каждую
-- попытку: кому, удачно ли (Telegram отвечает 403, если родитель остановил бота), кто отправил. Только service role.
create table if not exists public.crm_receipt_sends (
  id bigint generated always as identity primary key,
  receipt_number integer not null,
  telegram_id bigint not null,
  ok boolean not null,
  error text,
  message_id bigint,
  sent_by uuid,
  sent_at timestamptz not null default now()
);
create index if not exists crm_receipt_sends_number on public.crm_receipt_sends (receipt_number, sent_at desc);
comment on table public.crm_receipt_sends is 'ИИ-помощник CRM: квитанции, отправленные родителям в личку через @SuperIntellektBot («Отправить родителю»): кому (telegram_id), удачно ли, ошибка Telegram, кто отправил. Только service role (функция crm-assistant).';
alter table public.crm_receipt_sends enable row level security;
revoke all on public.crm_receipt_sends from anon, authenticated;
