-- Super Intellekt Kids, the teacher's profile: the sik-teacher tick every 10 minutes tells a teacher about the so'm
-- credited to him (a started month, a payment of the parents, money that went back). It runs only while a credited row
-- waits to be told; the function itself keeps silent at night.
select cron.unschedule(jobid) from cron.job where jobname = 'sik-teacher-tick';
select cron.schedule('sik-teacher-tick', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/sik-teacher?tick=1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-crm-secret', (select qiymat from public.crm_maxfiy where kalit = 'tg_ichki')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
  where exists (select 1 from public.sik_teacher_commissions where notified_at is null);
$$);
