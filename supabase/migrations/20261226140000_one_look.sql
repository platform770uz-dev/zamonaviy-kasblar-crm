-- One look for every screen of SuperIntellekt and five minutes of math a day (owner, 2026-12-25).
-- start_look is off here: applying this file changes nothing. The pupils named in obuna_free keep their present look until look_students_from.
alter table public.obuna_settings
  add column start_look boolean not null default false,
  add column look_students_from timestamptz default '2027-01-06 00:00+05';
