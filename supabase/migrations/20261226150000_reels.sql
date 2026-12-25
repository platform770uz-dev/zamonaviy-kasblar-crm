-- «Oyning eng yaxshi roligi» (owner, 2026-12-25): a child sends reels to the bot, a teacher gives 1–5 for the speech, the frame
-- and the editing without seeing whose reel it is, the best average of the month wins, the owner confirms the 100 000 so'm.
-- The video itself stays in Telegram: only its file id is kept. The switch start_reels is off here: this file changes nothing.
alter table public.obuna_settings
  add column start_reels boolean not null default false,
  add column reel_som integer not null default 100000 check (reel_som between 0 and 10000000);

create table public.sik_reels (
  id bigint generated always as identity primary key,
  child_id uuid not null references public.sik_children(id) on delete cascade,
  parent_id bigint not null,
  file_id text not null,
  file_uid text not null,
  kind text not null check (kind in ('video', 'video_note', 'document')),
  duration integer,
  speech smallint check (speech between 1 and 5),
  frame smallint check (frame between 1 and 5),
  edit smallint check (edit between 1 and 5),
  rated_by bigint,
  rated_at timestamptz,
  created_at timestamptz not null default now(),
  unique (child_id, file_uid),
  check ((rated_at is null) = (speech is null) and (speech is null) = (frame is null) and (frame is null) = (edit is null))
);
create index sik_reels_month on public.sik_reels (created_at);
create index sik_reels_wait on public.sik_reels (id) where rated_at is null;
create table public.sik_reel_wins (
  month date primary key,
  reel_id bigint not null references public.sik_reels(id),
  som integer not null,
  by_id bigint not null,
  at timestamptz not null default now(),
  given_at timestamptz
);
alter table public.sik_reels enable row level security;
alter table public.sik_reel_wins enable row level security;
revoke all on public.sik_reels, public.sik_reel_wins from public, anon, authenticated;
grant all on public.sik_reels, public.sik_reel_wins to service_role;

-- the best reel of each child in a span of time, the highest average first; of two equal ones the earlier
create function public.sik_reel_top(p_since timestamptz, p_until timestamptz, p_top integer default 10)
returns table (id bigint, child_id uuid, name text, speech smallint, frame smallint, edit smallint, avg numeric, reels bigint) language sql stable security definer set search_path = '' as $$
  with r as (select x.*, x.speech + x.frame + x.edit as s, count(*) over (partition by x.child_id) as n,
      row_number() over (partition by x.child_id order by x.speech + x.frame + x.edit desc, x.id) as k
    from public.sik_reels x where x.rated_at is not null and x.created_at >= p_since and x.created_at < p_until)
  select r.id, r.child_id, c.name, r.speech, r.frame, r.edit, round(r.s / 3.0, 1), r.n from r join public.sik_children c on c.id = r.child_id
  where r.k = 1 order by r.s desc, r.id limit p_top;
$$;
revoke all on function public.sik_reel_top(timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.sik_reel_top(timestamptz, timestamptz, integer) to service_role;
