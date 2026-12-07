-- «Ssenariy»: the AI script writer for vlogs inside the Super Ayiq app (@SuperIntellektBot), function sik-ssenariy.
-- Owner's request 2026-12-07: a chat with a daily limit; the owner and the children use it to write scripts for vlogs.
-- Only the service role (the function) reads and writes these tables.

-- A conversation. telegram_id — who writes: a parent's account (the child writes from it, child_id says which child)
-- or a staff member; role — as the function saw it when the conversation started. closed_at — hidden by the user.
create table public.sik_ai_threads (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null,
  child_id uuid references public.sik_children(id) on delete set null,
  role text not null check (role in ('child', 'owner', 'admin', 'teacher')),
  title text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);
create index sik_ai_threads_user_idx on public.sik_ai_threads (telegram_id, updated_at desc) where closed_at is null;

-- The messages: the text the user wrote and the text of the answer (thinking is not kept). The answer carries the
-- model that wrote it and its tokens, for the owner's numbers.
create table public.sik_ai_messages (
  id bigint generated always as identity primary key,
  thread_id uuid not null references public.sik_ai_threads(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  text text not null,
  model text,
  stop_reason text,
  input_tokens integer,
  output_tokens integer,
  cache_read_tokens integer,
  cache_write_tokens integer,
  ms integer,
  created_at timestamptz not null default now()
);
create index sik_ai_messages_thread_idx on public.sik_ai_messages (thread_id, id);
create index sik_ai_messages_created_idx on public.sik_ai_messages (created_at);

-- Messages taken from the daily allowance, per Tashkent day: 'c:<child id>' — a child, 'u:<telegram id>' — a staff
-- member, '*' — everyone together (the common daily cap).
create table public.sik_ai_usage (
  day date not null,
  who text not null,
  n integer not null default 0 check (n >= 0),
  primary key (day, who)
);

alter table public.sik_ai_threads enable row level security;
alter table public.sik_ai_messages enable row level security;
alter table public.sik_ai_usage enable row level security;
revoke all on public.sik_ai_threads, public.sik_ai_messages, public.sik_ai_usage from anon, authenticated;

-- Takes one message from the allowance, or says why not. p_limit — the person's daily limit (null: none), p_total —
-- the common daily cap (null: the person is not held by it, as the owner). Both are checked and taken in one step, so
-- two messages sent at once cannot pass the limit. Rows are locked in the same order ('*' first) by every call.
create or replace function public.sik_ai_take(p_who text, p_limit integer, p_total integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'Asia/Tashkent')::date;
  v_all integer;
  v_mine integer;
begin
  if p_who is null or p_who = '*' or length(p_who) > 80 then
    raise exception 'sik_ai_take: who';
  end if;
  insert into sik_ai_usage (day, who) values (v_day, '*') on conflict do nothing;
  insert into sik_ai_usage (day, who) values (v_day, p_who) on conflict do nothing;
  select n into v_all from sik_ai_usage where day = v_day and who = '*' for update;
  select n into v_mine from sik_ai_usage where day = v_day and who = p_who for update;
  if p_limit is not null and v_mine >= p_limit then
    return jsonb_build_object('ok', false, 'reason', 'limit', 'used', v_mine, 'limit', p_limit, 'day', v_day);
  end if;
  if p_total is not null and v_all >= p_total then
    return jsonb_build_object('ok', false, 'reason', 'total', 'used', v_mine, 'limit', p_limit, 'day', v_day);
  end if;
  update sik_ai_usage set n = n + 1 where day = v_day and who in ('*', p_who);
  return jsonb_build_object('ok', true, 'used', v_mine + 1, 'limit', p_limit, 'day', v_day);
end;
$$;

-- Gives a message back when the answer was not written (the model or the network failed).
create or replace function public.sik_ai_give_back(p_who text, p_day date)
returns void
language sql
security definer
set search_path = public
as $$
  update sik_ai_usage set n = greatest(n - 1, 0) where day = p_day and who in ('*', p_who);
$$;

-- The owner's numbers for the last p_days Tashkent days: answers, people, tokens — per day, role and model.
-- Summed in the database: PostgREST returns at most 1000 rows.
create or replace function public.sik_ai_stats(p_days integer default 7)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with d as (
    select (m.created_at at time zone 'Asia/Tashkent')::date as day,
           t.role,
           coalesce(m.model, '') as model,
           count(*) as answers,
           count(distinct t.telegram_id) as people,
           coalesce(sum(m.input_tokens), 0) as input_tokens,
           coalesce(sum(m.output_tokens), 0) as output_tokens,
           coalesce(sum(m.cache_read_tokens), 0) as cache_read_tokens,
           coalesce(sum(m.cache_write_tokens), 0) as cache_write_tokens
      from sik_ai_messages m
      join sik_ai_threads t on t.id = m.thread_id
     where m.role = 'assistant'
       and m.created_at >= ((now() at time zone 'Asia/Tashkent')::date - (least(greatest(coalesce(p_days, 7), 1), 92) - 1))::timestamp at time zone 'Asia/Tashkent'
     group by 1, 2, 3
  )
  select coalesce(jsonb_agg(to_jsonb(d) order by d.day desc, d.role, d.model), '[]'::jsonb) from d;
$$;

revoke all on function public.sik_ai_take(text, integer, integer) from public, anon, authenticated;
revoke all on function public.sik_ai_give_back(text, date) from public, anon, authenticated;
revoke all on function public.sik_ai_stats(integer) from public, anon, authenticated;
grant execute on function public.sik_ai_take(text, integer, integer) to service_role;
grant execute on function public.sik_ai_give_back(text, date) to service_role;
grant execute on function public.sik_ai_stats(integer) to service_role;
