-- Super Intellekt Kids, the teacher's profile: the owner's list — every active member of the staff and everyone who
-- has students or has ever earned something, with the four numbers of his money (see sik_teacher_money).
create or replace function public.sik_teacher_list(p_month_start timestamptz)
returns table (teacher_id bigint, name text, username text, role text, active boolean, students integer, balance bigint, month bigint, pending bigint, paid bigint)
language sql stable security definer set search_path = '' as $$
  with ids as (
    select f.telegram_id as id from public.sik_staff f where f.status = 'active'
    union select s.teacher_id from public.sik_teacher_students s
    union select c.teacher_id from public.sik_teacher_commissions c
    union select m.teacher_id from public.sik_teacher_months m
  )
  select i.id, f.name, f.username, coalesce(f.role, 'teacher'), coalesce(f.status = 'active', false),
    (select count(*) from public.sik_teacher_students s where s.teacher_id = i.id)::integer,
    m.balance, m.month, m.pending, m.paid
  from ids i
  left join public.sik_staff f on f.telegram_id = i.id
  cross join lateral public.sik_teacher_money(array[i.id], p_month_start) m
  order by coalesce(f.status = 'active', false) desc, f.created_at nulls last, i.id;
$$;
revoke all on function public.sik_teacher_list(timestamptz) from public, anon, authenticated;
grant execute on function public.sik_teacher_list(timestamptz) to service_role;
