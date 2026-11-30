-- Вход в CRM через Google (решения владельца 2026-11-30).
-- Сотрудник входит Google-аккаунтом → строка crm_staff со статусом pending → владелец решает в @teachnova_bot
-- (функция teachnova-bot, кнопки «cg:…»). Права — по разделам, каждому вручную: crm_staff.sections.
-- Прежние пути входа (PIN руководителя, ссылка из бота) пока работают: их выключат отдельной миграцией,
-- когда владелец проверит вход через Google.

create table if not exists public.crm_staff (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null check (char_length(email) <= 200),
  full_name text check (char_length(full_name) <= 120),
  role text not null default 'staff' check (role in ('owner', 'staff')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'blocked')),
  sections text[] not null default '{}',
  requested_at timestamptz not null default now(),
  notified_at timestamptz,
  decided_at timestamptz,
  decided_by bigint,
  last_seen_at timestamptz
);
comment on table public.crm_staff is 'CRM: Google-аккаунты сотрудников. pending — ждёт решения владельца в @teachnova_bot; approved — входит, видит разделы sections; blocked — нет доступа. role owner — владелец (все разделы). Клиенты читают и меняют только через функции crm_access_me, crm_staff_list, crm_staff_update.';
alter table public.crm_staff enable row level security;
revoke all on public.crm_staff from anon, authenticated;

-- Владелец CRM: как раньше (tg_chatlar, rol owner) или Google-аккаунт, который владелец назвал своим в боте.
create or replace function private.is_crm_owner()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.tg_chatlar t
    where t.auth_user_id = (select auth.uid()) and t.rol = 'owner' and t.tasdiqlangan is true and t.bloklangan is false
  ) or exists (
    select 1 from public.crm_staff s
    where s.user_id = (select auth.uid()) and s.role = 'owner' and s.status = 'approved'
  );
$$;

-- Доступ к CRM: прежние пути + одобренный владельцем Google-сотрудник.
create or replace function crm_private.has_crm_access()
returns boolean language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null and (
    public.is_admin()
    or exists (select 1 from public.tg_chatlar t where t.auth_user_id = auth.uid() and t.tasdiqlangan and not t.bloklangan)
    or exists (select 1 from public.crm_web_login w where w.auth_user_id = auth.uid() and w.enabled)
    or exists (select 1 from public.crm_staff s where s.user_id = auth.uid() and s.status = 'approved')
  );
$$;

-- Раздел открыт: владельцу — все; Google-сотруднику — отмеченные владельцем; прежнему входу (PIN, ссылка из бота) — все,
-- как было до разделов.
create or replace function public.crm_can(p_section text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select coalesce(private.is_crm_owner(), false)
    or exists (select 1 from public.crm_staff s where s.user_id = auth.uid() and s.status = 'approved' and p_section = any (s.sections))
    or (not exists (select 1 from public.crm_staff s where s.user_id = auth.uid()) and crm_private.has_crm_access());
$$;

-- Кто я для CRM: владелец, прежний вход или Google-сотрудник с разделами. Заодно отмечает, когда сотрудник заходил.
create or replace function public.crm_access_me()
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_staff public.crm_staff;
  v_found boolean;
begin
  if v_uid is null then return jsonb_build_object('status', 'anonymous'); end if;
  select * into v_staff from public.crm_staff where user_id = v_uid;
  v_found := found;
  if v_found and v_staff.status = 'approved' and (v_staff.last_seen_at is null or v_staff.last_seen_at < now() - interval '5 minutes') then
    update public.crm_staff set last_seen_at = now() where user_id = v_uid;
  end if;
  return jsonb_build_object(
    'owner', coalesce(private.is_crm_owner(), false),
    'legacy', (not v_found) and crm_private.has_crm_access(),
    'status', case when v_found then v_staff.status else 'new' end,
    'role', v_staff.role,
    'sections', coalesce(to_jsonb(v_staff.sections), '[]'::jsonb),
    'email', coalesce(v_staff.email, (select u.email from auth.users u where u.id = v_uid))
  );
end;
$$;

-- Список Google-сотрудников — только владельцу.
create or replace function public.crm_staff_list()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not coalesce(private.is_crm_owner(), false) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', s.user_id, 'email', s.email, 'full_name', s.full_name, 'role', s.role, 'status', s.status,
      'sections', to_jsonb(s.sections), 'requested_at', s.requested_at, 'decided_at', s.decided_at,
      'last_seen_at', s.last_seen_at, 'me', s.user_id = auth.uid()
    ) order by (s.status = 'pending') desc, s.requested_at desc)
    from public.crm_staff s
  ), '[]'::jsonb);
end;
$$;

-- Владелец меняет статус, роль и разделы сотрудника. Себя закрыть или разжаловать нельзя.
create or replace function public.crm_staff_update(p_user uuid, p_status text default null, p_sections text[] default null, p_role text default null)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_allowed text[] := array['dashboard', 'leads', 'script', 'vacancies', 'archive', 'tabs', 'money', 'students', 'operators'];
begin
  if not coalesce(private.is_crm_owner(), false) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status is not null and p_status not in ('pending', 'approved', 'blocked') then raise exception 'bad_status'; end if;
  if p_role is not null and p_role not in ('owner', 'staff') then raise exception 'bad_role'; end if;
  if p_sections is not null and exists (select 1 from unnest(p_sections) x where not (x = any (v_allowed))) then raise exception 'bad_section'; end if;
  if p_user = auth.uid() and ((p_status is not null and p_status <> 'approved') or (p_role is not null and p_role <> 'owner')) then
    raise exception 'cannot_change_self';
  end if;
  update public.crm_staff set
    status = coalesce(p_status, status),
    role = coalesce(p_role, role),
    sections = case when p_sections is null then sections
                    else coalesce((select array_agg(distinct x order by x) from unnest(p_sections) x), '{}'::text[]) end,
    decided_at = case when p_status is not null or p_role is not null then now() else decided_at end
  where user_id = p_user;
  if not found then raise exception 'not_found'; end if;
  return public.crm_staff_list();
end;
$$;

revoke all on function public.crm_can(text) from public, anon;
revoke all on function public.crm_access_me() from public, anon;
revoke all on function public.crm_staff_list() from public, anon;
revoke all on function public.crm_staff_update(uuid, text, text[], text) from public, anon;
grant execute on function public.crm_can(text) to authenticated;
grant execute on function public.crm_access_me() to authenticated;
grant execute on function public.crm_staff_list() to authenticated;
grant execute on function public.crm_staff_update(uuid, text, text[], text) to authenticated;

-- Новые аккаунты Supabase Auth — только через Google (хук Before User Created; включается в панели
-- Authentication → Hooks). Прежние способы входа создают пользователей сами (crm-web-login, crm-browser-login,
-- crm-telegram-login) и помечают их app_metadata — их пропускаем, пока эти способы не выключены.
-- Регистрация по почте и паролю остаётся закрытой, как была.
create or replace function public.hook_crm_signup_google_only(event jsonb)
returns jsonb language plpgsql
as $$
declare
  v_meta jsonb := coalesce(event -> 'user' -> 'app_metadata', '{}'::jsonb);
begin
  if v_meta ->> 'provider' = 'google' or v_meta ? 'crm_telegram_chat_id' or v_meta ? 'crm_web_pin' then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'Signups are only allowed with Google.'));
end;
$$;
grant execute on function public.hook_crm_signup_google_only(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_crm_signup_google_only(jsonb) from authenticated, anon, public;
