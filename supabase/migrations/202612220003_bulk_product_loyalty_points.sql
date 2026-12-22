begin;

create or replace function public.set_product_loyalty_points(updates_input jsonb)
returns void language plpgsql security invoker set search_path = public as $$
declare
  change record;
  product record;
begin
  if auth.uid() is null or not public.has_permission('products.update') then
    raise exception 'Tài khoản không có quyền sửa điểm của sản phẩm.';
  end if;
  if jsonb_typeof(updates_input) is distinct from 'array' then
    raise exception 'Danh sách cập nhật điểm không hợp lệ.';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(updates_input) as entry(product_id uuid)
    group by product_id having count(*) > 1 or product_id is null
  ) then raise exception 'Danh sách có mã sản phẩm thiếu hoặc bị trùng.'; end if;

  -- Lock products in a consistent order. Any conflict rolls back the batch.
  for change in
    select * from jsonb_to_recordset(updates_input) as entry(product_id uuid, points integer, expected_points integer)
    order by product_id
  loop
    if change.points is null or change.points < 0 or change.expected_points is null or change.expected_points < 0 then
      raise exception 'Điểm tích lũy phải là số nguyên không âm.';
    end if;
    select id, name, loyalty_points_per_unit into product
    from public.products where id = change.product_id and deleted_at is null for update;
    if not found then raise exception 'Một sản phẩm không còn trong danh sách. Hãy tải lại.'; end if;
    if product.loyalty_points_per_unit = change.points then continue; end if;
    if product.loyalty_points_per_unit <> change.expected_points then
      raise exception 'Điểm của sản phẩm "%" vừa thay đổi. Hãy tải lại để kiểm tra.', product.name;
    end if;
    update public.products set loyalty_points_per_unit = change.points where id = product.id;
  end loop;
end $$;

revoke all on function public.set_product_loyalty_points(jsonb) from public, anon;
grant execute on function public.set_product_loyalty_points(jsonb) to authenticated;

commit;
