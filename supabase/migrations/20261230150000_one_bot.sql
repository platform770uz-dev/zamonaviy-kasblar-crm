-- One bot (owner, 2026-12-28 «надо делать бот единственный», 2026-12-30 «Да, 6 января»): Tez aytish opens inside
-- @SuperIntellektBot from this moment on. Null: never (the way back). The other half of the switch is the same moment in the
-- row 'one_bot' of tez_aytish_settings in project trxnsqpdekokqvtefxlt.
alter table public.obuna_settings add column if not exists one_bot_from timestamptz;
comment on column public.obuna_settings.one_bot_from is 'From when Tez aytish is inside @SuperIntellektBot: the homework button, ?start=tz_<code>, one child for several accounts (sik_legacy_students.links). Null: off.';
