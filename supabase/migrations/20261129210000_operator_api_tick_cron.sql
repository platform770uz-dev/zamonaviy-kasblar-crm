-- Operator profile: the operator-api tick every 10 minutes (a lead not called within 24 hours after its time goes back
-- to the shared queue; at 13:00 Mon–Sat each operator hears how many calls and meetings he has today).
-- It runs only while the profile is on or somebody holds a lead.
select cron.unschedule(jobid) from cron.job where jobname = 'operator-api-tick';
select cron.schedule('operator-api-tick', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/operator-api?tick=1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-crm-secret', (select qiymat from public.crm_maxfiy where kalit = 'tg_ichki')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
  where exists (select 1 from public.operator_lead_claims where released_at is null)
     or exists (select 1 from public.operator_settings where key = 'profile' and value->>'live' = 'true');
$$);
