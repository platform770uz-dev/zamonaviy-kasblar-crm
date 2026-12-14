-- «B2B заказы»: лиды бизнесов на рекламные ролики, отдельно от учеников (route 'b2b' в meta-yba-webhook).
alter table public.meta_lead_forms drop constraint if exists meta_lead_forms_route_check;
alter table public.meta_lead_forms add constraint meta_lead_forms_route_check
  check (route = any (array['academy'::text, 'hr'::text, 'b2b'::text, 'ignore'::text]));

insert into public.custom_tabs (id, name, icon, fields, viewer_roles, editor_roles, created_by)
select 'b2b50000-2c41-4d7a-9a5e-3f0c8d1e7a21', 'B2B заказы', '🏢',
  '[{"name":"Имя","type":"text"},{"name":"Телефон","type":"phone"},{"name":"Бизнес в Фергане","type":"text"},
    {"name":"Скидка 50 000","type":"text"},{"name":"Дата заявки","type":"date"},{"name":"Holat","type":"status"}]'::jsonb,
  array['owner','manager'], array['owner','manager'], created_by
from public.custom_tabs where id = '20b419be-7a75-4051-9993-6c755c4a5d68'
on conflict (id) do nothing;
