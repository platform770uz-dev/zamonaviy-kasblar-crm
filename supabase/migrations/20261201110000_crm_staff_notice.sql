-- Telegram xabari CRM ruxsati o‘zgarganda (rahbar qarori 2026-12-01: «har safar ruxsat o‘zgarganda»).
-- Xodimga — agar uning Telegram’i CRM akkauntiga ulangan bo‘lsa (crm_staff.tg_chat_id; rahbar @teachnova_bot dagi
-- «🔗 Telegram’ini ulash» tugmasi bilan ulaydi), egalarga — eslatma. Xabarni teachnova-bot?crm_staff_notice=1 yuboradi.
-- CRM → «Доступ» da har bir belgi darhol saqlanadi, shuning uchun xabar 40 soniya kutadi: ketma-ket o‘zgarishlar bitta
-- xabarga yig‘iladi (notice_before — birinchi o‘zgarishdan oldingi holat, notice_due_at — yuborish vaqti).
alter table public.crm_staff
  add column if not exists tg_chat_id bigint,
  add column if not exists notice_before jsonb,
  add column if not exists notice_due_at timestamptz;
comment on column public.crm_staff.tg_chat_id is 'Xodimning Telegram chat_id si (@teachnova_bot): CRM ruxsati o‘zgarsa, unga xabar boradi';
comment on column public.crm_staff.notice_before is 'Navbatdagi xabar uchun: birinchi o‘zgarishdan oldingi status/role/sections';
comment on column public.crm_staff.notice_due_at is 'Navbatdagi xabar vaqti (pg_cron crm-staff-notice yuboradi)';

create or replace function public.crm_staff_update(p_user uuid, p_status text default null, p_sections text[] default null, p_role text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_allowed text[] := array['dashboard', 'leads', 'script', 'vacancies', 'archive', 'tabs', 'money', 'students', 'operators'];
  v_old public.crm_staff;
  v_new public.crm_staff;
begin
  if not coalesce(private.is_crm_owner(), false) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status is not null and p_status not in ('pending', 'approved', 'blocked') then raise exception 'bad_status'; end if;
  if p_role is not null and p_role not in ('owner', 'staff') then raise exception 'bad_role'; end if;
  if p_sections is not null and exists (select 1 from unnest(p_sections) x where not (x = any (v_allowed))) then raise exception 'bad_section'; end if;
  if p_user = auth.uid() and ((p_status is not null and p_status <> 'approved') or (p_role is not null and p_role <> 'owner')) then
    raise exception 'cannot_change_self';
  end if;
  select * into v_old from public.crm_staff where user_id = p_user for update;
  if not found then raise exception 'not_found'; end if;
  update public.crm_staff set
    status = coalesce(p_status, status),
    role = coalesce(p_role, role),
    sections = case when p_sections is null then sections
                    else coalesce((select array_agg(distinct x order by x) from unnest(p_sections) x), '{}'::text[]) end,
    decided_at = case when p_status is not null or p_role is not null then now() else decided_at end
  where user_id = p_user
  returning * into v_new;
  -- Bo‘limlar faqat ruxsatli xodim uchun ahamiyatli: egasi hammasini ko‘radi, yopilgan hech narsani ko‘rmaydi.
  if (v_new.status, v_new.role) is distinct from (v_old.status, v_old.role)
     or (v_new.status = 'approved' and v_new.role = 'staff' and v_new.sections is distinct from v_old.sections) then
    update public.crm_staff set
      notice_before = coalesce(notice_before, jsonb_build_object('status', v_old.status, 'role', v_old.role, 'sections', to_jsonb(v_old.sections))),
      notice_due_at = now() + interval '40 seconds'
    where user_id = p_user;
  end if;
  return public.crm_staff_list();
end $$;

-- Har daqiqada, faqat navbatda xabar bo‘lsa (tg_ichki siri crm_maxfiy dan, teachnova-callback-reminders kabi).
select cron.schedule('crm-staff-notice', '* * * * *', $cron$
  select net.http_post(
    url := 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/teachnova-bot?crm_staff_notice=1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-crm-secret', (select qiymat from public.crm_maxfiy where kalit = 'tg_ichki')),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000)
  where exists (select 1 from public.crm_staff where notice_due_at <= now());
$cron$);
