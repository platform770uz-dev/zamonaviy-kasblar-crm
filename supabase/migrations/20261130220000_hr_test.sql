-- hr.superayiq.uz: тест кандидатов на сайте вакансии (функция hr-test).
-- hr_test_config — ключ теста по вакансии: баллы за ответы, черты, правила уровней. Сайт ключа не видит,
--   а сам ключ в репозиторий не кладём (репозиторий публичный): строка вносится отдельно, не миграцией.
-- hr_test_submissions — каждая отправка теста: частота с одного адреса, повторные попытки по телефону, полный ответ.
-- Обе таблицы — только для service_role (RLS включён, политик нет).

create table if not exists public.hr_test_config (
  vacancy text primary key,
  config jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.hr_test_config enable row level security;

create table if not exists public.hr_test_submissions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  vacancy text not null,
  ip_hash text,
  phone9 text,
  record_id uuid,
  level text,
  score integer,
  repeat boolean not null default false,
  payload jsonb
);
create index if not exists hr_test_submissions_phone_idx on public.hr_test_submissions (vacancy, phone9);
create index if not exists hr_test_submissions_ip_idx on public.hr_test_submissions (ip_hash, created_at);
alter table public.hr_test_submissions enable row level security;

revoke all on public.hr_test_config from anon, authenticated;
revoke all on public.hr_test_submissions from anon, authenticated;
