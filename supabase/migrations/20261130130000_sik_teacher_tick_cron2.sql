-- Super Intellekt Kids, the teacher's profile: the sik-teacher tick now also sends the evening list of students
-- without homework (20:00) and the owners' list of what the teachers are owed on the 1st of the month (owner's survey,
-- 2026-11-30). It runs every 10 minutes while a teacher has students, a credited row waits to be told, or something is
-- still owed; the function itself decides by the hour what to send.
select cron.unschedule(jobid) from cron.job where jobname = 'sik-teacher-tick';
select cron.schedule('sik-teacher-tick', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/sik-teacher?tick=1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-crm-secret', (select qiymat from public.crm_maxfiy where kalit = 'tg_ichki')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
  where exists (select 1 from public.sik_teacher_students)
     or exists (select 1 from public.sik_teacher_commissions where notified_at is null or payout_id is null);
$$);
