begin;

-- NULL inherits the product rate. Zero explicitly disables points for this SKU.
alter table public.product_variants add column if not exists loyalty_points_per_unit integer
  check (loyalty_points_per_unit >= 0);

do $$
declare definition text; original text;
begin
  definition := pg_get_functiondef('public.create_pos_order(uuid,numeric,text,uuid,numeric,jsonb,text,text,text,text)'::regprocedure);
  if position('variant_record.loyalty_points_per_unit' in definition) = 0 then
    original := definition;
    definition := replace(definition, 'product_record.loyalty_points_per_unit::numeric',
      'coalesce(variant_record.loyalty_points_per_unit,product_record.loyalty_points_per_unit)::numeric');
    if definition = original then raise exception 'Unsupported checkout loyalty calculation'; end if;
    execute definition;
  end if;

  -- Only invoices that predate the checkout snapshot need the current SKU rate.
  definition := pg_get_functiondef('public.link_order_to_customer(uuid,uuid)'::regprocedure);
  if position('v.loyalty_points_per_unit' in definition) = 0 then
    original := definition;
    definition := replace(definition, 'sum(p.loyalty_points_per_unit::numeric * item.quantity)',
      'sum(coalesce(v.loyalty_points_per_unit,p.loyalty_points_per_unit)::numeric * item.quantity)');
    if definition = original then raise exception 'Unsupported invoice loyalty calculation'; end if;
    original := definition;
    definition := replace(definition, 'join public.products p on p.id = item.product_id',
      E'left join public.product_variants v on v.id = item.variant_id\n    join public.products p on p.id = coalesce(item.product_id,v.product_id)');
    if definition = original then raise exception 'Unsupported invoice product lookup'; end if;
    execute definition;
  end if;
end $$;

create or replace function public.set_variant_loyalty_points(updates_input jsonb)
returns void language plpgsql security invoker set search_path = public as $$
declare change record; variant record;
begin
  if auth.uid() is null or not public.has_permission('products.update') then
    raise exception 'Tài khoản không có quyền sửa điểm của biến thể.';
  end if;
  if jsonb_typeof(updates_input) is distinct from 'array' then
    raise exception 'Danh sách cập nhật điểm không hợp lệ.';
  end if;
  if exists (select 1 from jsonb_array_elements(updates_input) entry
      where not (entry ?& array['variant_id','points','expected_points']))
    or exists (select 1 from jsonb_to_recordset(updates_input) as entry(variant_id uuid)
      group by variant_id having count(*) > 1 or variant_id is null)
  then raise exception 'Danh sách biến thể thiếu thông tin hoặc có mã bị trùng.'; end if;

  for change in
    select * from jsonb_to_recordset(updates_input) as entry(variant_id uuid, points integer, expected_points integer)
    order by variant_id
  loop
    if change.points < 0 or change.expected_points < 0 then
      raise exception 'Điểm tích lũy phải là số nguyên không âm.';
    end if;
    select v.id, v.sku, v.loyalty_points_per_unit into variant
    from public.product_variants v join public.products p on p.id = v.product_id
    where v.id = change.variant_id and v.is_active and p.deleted_at is null for no key update of v;
    if not found then raise exception 'Một SKU đang nhập không còn hoạt động. Hãy tải lại danh sách.'; end if;
    if variant.loyalty_points_per_unit is not distinct from change.points then continue; end if;
    if variant.loyalty_points_per_unit is distinct from change.expected_points then
      raise exception 'Điểm của SKU "%" vừa thay đổi. Hãy tải lại để kiểm tra.', variant.sku;
    end if;
    update public.product_variants set loyalty_points_per_unit = change.points where id = variant.id;
  end loop;
end $$;

revoke all on function public.set_variant_loyalty_points(jsonb) from public, anon;
grant execute on function public.set_variant_loyalty_points(jsonb) to authenticated;

commit;
