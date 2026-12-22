-- Read recent session summaries separately from their product snapshots.
begin;

create index if not exists inventory_audits_recent_idx
  on public.inventory_audits (created_at desc, id);
create index if not exists inventory_audit_lines_audit_id_id_idx
  on public.inventory_audit_lines (audit_id, id);

create or replace function public.list_inventory_audit_summaries()
returns table(id uuid, created_at timestamptz, staff_name text, line_count integer, status text)
language sql stable security invoker set search_path = public as $$
  select audit.id, audit.created_at, audit.staff_name, summary.line_count, summary.status
  from (
    select a.id, a.created_at, a.staff_name from public.inventory_audits a
    order by a.created_at desc, a.id limit 50
  ) audit
  cross join lateral (
    select count(*)::integer as line_count,
      case
        when bool_or(snapshot.counted <> snapshot.comparison_stock) then 'mismatched'
        when count(*) = 0 or bool_or(snapshot.comparison_stock is null) then 'unknown'
        else 'matched'
      end as status
    from (
      select line.counted, coalesce(line.system_stock, variant.stock_quantity) as comparison_stock
      from public.inventory_audit_lines line
      left join (public.product_variants variant join public.products product
        on product.id = variant.product_id and product.deleted_at is null)
        on line.system_stock is null and variant.id = line.variant_id and variant.is_active
      where line.audit_id = audit.id
    ) snapshot
  ) summary
  order by audit.created_at desc, audit.id;
$$;

create or replace function public.get_inventory_audit_details(audit_id_input uuid)
returns table(id uuid, product_name text, sku text, counted integer, system_stock integer,
              current_stock integer, barcode text, image_url text)
language sql stable security invoker set search_path = public as $$
  select line.id, line.product_name, line.sku, line.counted, line.system_stock,
    case when line.system_stock is null then variant.stock_quantity end,
    variant.barcode, image.image_url
  from public.inventory_audit_lines line
  left join (public.product_variants variant join public.products product
    on product.id = variant.product_id and product.deleted_at is null)
    on variant.id = line.variant_id and variant.is_active
  left join lateral (
    select i.image_url from public.product_images i
    where i.product_id = variant.product_id and (
      i.variant_id = variant.id or (i.variant_id is null and i.variant_value_id is null)
    )
    order by (i.variant_id is not null) desc, i.is_primary desc, i.sort_order, i.id limit 1
  ) image on true
  where line.audit_id = audit_id_input
  order by line.id;
$$;

revoke all on function public.list_inventory_audit_summaries() from public, anon;
revoke all on function public.get_inventory_audit_details(uuid) from public, anon;
grant execute on function public.list_inventory_audit_summaries() to authenticated, service_role;
grant execute on function public.get_inventory_audit_details(uuid) to authenticated, service_role;

commit;
