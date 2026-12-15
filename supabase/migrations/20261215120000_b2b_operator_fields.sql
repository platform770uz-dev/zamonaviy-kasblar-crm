-- «B2B заказы» в панели оператора (operator-api, 2026-12-15): оператор берёт заявку бизнеса и пишет результат звонка.
-- Владелец видит это в CRM в двух новых полях вкладки: кто работает с бизнесом и чем кончился последний звонок.
update public.custom_tabs
set fields = fields
  || case when fields @> '[{"name":"Оператор"}]'::jsonb then '[]'::jsonb else '[{"name":"Оператор","type":"text"}]'::jsonb end
  || case when fields @> '[{"name":"Результат звонка"}]'::jsonb then '[]'::jsonb else '[{"name":"Результат звонка","type":"text"}]'::jsonb end
where id = 'b2b50000-2c41-4d7a-9a5e-3f0c8d1e7a21';
