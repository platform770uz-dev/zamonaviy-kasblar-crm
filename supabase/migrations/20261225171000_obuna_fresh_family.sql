-- The window for a child who has only signed up is for families new to the course: where another child of the parent is
-- already a student (or the same child stands twice), nothing changes.
create or replace function public.obuna_fresh(p_child uuid, p_now timestamptz default now())
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sik_children c join public.obuna_settings s on s.id = 1 and s.enabled and s.new_window
    where c.id = p_child and c.status = 'new'
      and not exists (select 1 from public.sik_children k where k.parent_id = c.parent_id and k.status = 'student')
      and not exists (select 1 from public.sik_bookings b where b.child_id = c.id
        and (b.status not in ('expired', 'cancelled', 'pending_payment') or (b.status = 'pending_payment' and coalesce(b.hold_until, p_now + interval '1 day') > p_now)))
      and not exists (select 1 from public.sik_payments y where y.parent_id = c.parent_id and y.status = 'pending'));
$$;
