-- «Yo‘l» (owner, 2026-12-25): a new family first plays the story of Bahodir, then sees the 99 000 window;
-- after the payment a test finds the child's step. The switch start_way is off here: applying this file changes nothing.
-- What is kept: the first time a parent (the Telegram id that sik_parents holds already) reached a step, and for each task
-- how often it was shown and answered right, with nobody's name or id. Nothing else about the child leaves the phone.
alter table public.obuna_settings add column start_way boolean not null default false;

create table public.sik_way (
  parent_id bigint not null,
  step text not null check (step in ('open','reel','age','q1','q2','q3','offer','early','film','name','level')),
  at timestamptz not null default now(),
  primary key (parent_id, step)
);
create table public.sik_way_items (
  item text primary key check (item ~ '^[a-e]q?[0-9]{1,2}$'),
  lv smallint not null check (lv between 1 and 5),
  shown integer not null default 0,
  right_n integer not null default 0
);
alter table public.sik_way enable row level security;
alter table public.sik_way_items enable row level security;
revoke all on public.sik_way, public.sik_way_items from public, anon, authenticated;

create function public.sik_way_answers(p_items jsonb) returns void language sql security definer set search_path = '' as $$
  insert into public.sik_way_items as t (item, lv, shown, right_n)
  select x->>0, (x->>1)::smallint, count(*), count(*) filter (where x->>2 = '1') from jsonb_array_elements(p_items) x group by 1, 2
  on conflict (item) do update set shown = t.shown + excluded.shown, right_n = t.right_n + excluded.right_n, lv = excluded.lv;
$$;
-- how many families reached each step since a day; the order and the payment come from payme_orders
create function public.sik_way_funnel(p_from timestamptz default now() - interval '7 days') returns table (step text, families bigint) language sql stable security definer set search_path = '' as $$
  with w as (select s.step, s.parent_id from public.sik_way s where exists (select 1 from public.sik_way o where o.parent_id = s.parent_id and o.step = 'open' and o.at >= p_from)),
  o as (select distinct on (telegram_user_id, k) telegram_user_id, k from (select telegram_user_id, unnest(case when paid_at is not null and cancelled_at is null then array['order', 'paid'] else array['order'] end) k from public.payme_orders where plan = 'start' and created_at >= p_from) z)
  select n.step, count(distinct coalesce(w.parent_id, o.telegram_user_id)) from unnest(array['open','reel','age','q1','q2','q3','offer','early','film','name','order','paid','level']) with ordinality n(step, i)
  left join w on w.step = n.step left join o on o.k = n.step group by n.step, n.i order by n.i;
$$;
revoke all on function public.sik_way_answers(jsonb) from public, anon, authenticated;
revoke all on function public.sik_way_funnel(timestamptz) from public, anon, authenticated;
grant execute on function public.sik_way_answers(jsonb), public.sik_way_funnel(timestamptz) to service_role;
