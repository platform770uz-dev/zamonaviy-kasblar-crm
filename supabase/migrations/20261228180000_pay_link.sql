-- The link for a personal chat with a parent: t.me/SuperIntellektBot?start=tolov (or tolov_9_Laylo) leads straight to the
-- 99 000 in Payme (owner, 2026-12-28: «Включить»). On: update obuna_settings set start_link = true;
alter table public.obuna_settings add column if not exists start_link boolean not null default false;
