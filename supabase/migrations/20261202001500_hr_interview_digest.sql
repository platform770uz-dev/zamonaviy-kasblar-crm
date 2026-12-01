-- Утренний список собеседований (просьба владельца 2026-12-02: «утром в 9:00 каждый день в @teachnova_bot мне и
-- Шохруху — сколько сегодня собеседований и с кем; если нет — то нет»).
-- Каждый день в 04:00 UTC (9:00 по Ташкенту) cron зовёт gcal-sync с {"digest": true}: функция собирает собеседования
-- на сегодня по тому же правилу, что календарь, и шлёт список владельцам (tg_chatlar) и сотрудникам CRM с разделом
-- «Вакансии» и привязанным Telegram. Если на сегодня нет ни одного звонка «Пригласили на собеседование», функция
-- даже не вызывается; если собеседования отменены или перенесены, функция сама ничего не отправит.
select cron.schedule('hr-interview-digest', '0 4 * * *', $cron$
  select net.http_post(
    url := 'https://uzivivmrixstxjvzkksz.supabase.co/functions/v1/gcal-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-crm-secret', (select qiymat from public.crm_maxfiy where kalit = 'tg_ichki')),
    body := '{"digest": true}'::jsonb,
    timeout_milliseconds := 60000)
  where exists (
    select 1 from public.hr_calls
    where result = 'interview'
      and next_at >= date_trunc('day', now() at time zone 'Asia/Tashkent') at time zone 'Asia/Tashkent'
      and next_at < (date_trunc('day', now() at time zone 'Asia/Tashkent') + interval '1 day') at time zone 'Asia/Tashkent');
$cron$);
