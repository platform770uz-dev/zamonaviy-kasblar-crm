-- Super Intellekt Kids: the teachers' own bot (owner, 2026-11-30). A teacher presses Start and sends his phone; the
-- request (sik_staff, status pending) shows the owner the phone. The bot's username is kept in sik_settings.teacher_bot
-- (written by sik-teacher ?setup=1).
alter table public.sik_staff add column if not exists phone text;
comment on column public.sik_staff.phone is 'The phone the teacher shared in the teachers'' bot (shown to the owner with his request).';
