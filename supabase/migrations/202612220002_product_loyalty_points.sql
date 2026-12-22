-- Configure points per unit and record the earnable amount at checkout.
begin;

alter table public.products add column if not exists loyalty_points_per_unit integer not null default 0
  check (loyalty_points_per_unit >= 0);
alter table public.orders add column if not exists loyalty_points_available integer
  check (loyalty_points_available >= 0);
create index if not exists order_items_order_id_idx on public.order_items (order_id);

-- Keep the deployed product editor's stock and barcode behavior intact.
do $$
declare definition text; previous text;
begin
  definition := pg_get_functiondef('public.save_product_engine(jsonb)'::regprocedure);
  if position('loyalty_points_per_unit' in definition) = 0 then
    previous := definition;
    definition := replace(definition,
      'reward_points_cost,seo_title,seo_description)',
      'reward_points_cost,seo_title,seo_description,loyalty_points_per_unit)');
    if definition = previous then raise exception 'Unsupported product editor insert'; end if;
    previous := definition;
    definition := replace(definition,
      'nullif(payload->>''seo_description'',''''))',
      'nullif(payload->>''seo_description'',''''),coalesce((payload->>''loyalty_points_per_unit'')::integer,0))');
    if definition = previous then raise exception 'Unsupported product editor values'; end if;
    previous := definition;
    definition := replace(definition,
      'reward_points_cost=excluded.reward_points_cost,',
      'reward_points_cost=excluded.reward_points_cost,loyalty_points_per_unit=coalesce((payload->>''loyalty_points_per_unit'')::integer,products.loyalty_points_per_unit),');
    if definition = previous then raise exception 'Unsupported product editor update'; end if;
    execute definition;
  end if;
end $$;

-- Only ordinary cart lines earn points. A reward item also earns points if it
-- is purchased for money. Promotion gifts are inserted in a later loop.
do $$
declare definition text; previous text;
begin
  definition := pg_get_functiondef('public.create_pos_order(uuid,numeric,text,uuid,numeric,jsonb,text,text,text,text)'::regprocedure);
  if position('loyalty_points_available' in definition) = 0 then
    previous := definition;
    definition := replace(definition, 'points_earned_value integer:=0;',
      'points_earned_value integer:=0; earnable_points numeric:=0; reward_earnable_points numeric:=0;');
    if definition = previous then raise exception 'Unsupported checkout declarations'; end if;
    previous := definition;
    definition := replace(definition, '    if product_record.is_reward then',
      E'    earnable_points:=earnable_points+product_record.loyalty_points_per_unit::numeric*quantity_value;\n    if product_record.is_reward then\n      reward_earnable_points:=reward_earnable_points+product_record.loyalty_points_per_unit::numeric*quantity_value;');
    if definition = previous then raise exception 'Unsupported checkout cart loop'; end if;
    previous := definition;
    definition := replace(definition,
      'points_earned_value:=case when customer_id_input is null then 0 else floor(total_value/100000)::integer end;',
      $checkout$if points_redeemed_value>0 then earnable_points:=earnable_points-reward_earnable_points; end if;
  if earnable_points>2147483647 or coalesce(customer_record.points,0)-points_redeemed_value+earnable_points>2147483647 then
    raise exception 'Loyalty points exceed supported balance';
  end if;
  points_earned_value:=case when customer_id_input is null then 0 else earnable_points::integer end;$checkout$);
    if definition = previous then raise exception 'Unsupported checkout point calculation'; end if;
    previous := definition;
    definition := replace(definition, 'status,points_earned,points_redeemed)',
      'status,points_earned,points_redeemed,loyalty_points_available)');
    if definition = previous then raise exception 'Unsupported checkout order insert'; end if;
    previous := definition;
    definition := replace(definition, '''paid'',points_earned_value,points_redeemed_value) returning',
      '''paid'',points_earned_value,points_redeemed_value,earnable_points::integer) returning');
    if definition = previous then raise exception 'Unsupported checkout order values'; end if;
    execute definition;
  end if;
end $$;

alter table public.order_audit_events drop constraint if exists order_audit_events_event_type_check;
alter table public.order_audit_events add constraint order_audit_events_event_type_check
  check (event_type in ('created','cancelled','printed','deleted','restored','customer_linked'));

create or replace function public.link_order_to_customer(order_id_input uuid, customer_id_input uuid)
returns public.customers language plpgsql security definer set search_path = public as $$
declare target public.orders; customer public.customers; points_to_credit numeric;
begin
  if auth.uid() is null or not public.has_permission('customers.update') or not (
    public.has_permission('customers.purchase-history.view') or public.has_permission('orders')
  ) then raise exception 'Tài khoản không có quyền gắn hóa đơn cho khách hàng.'; end if;

  select * into target from public.orders where id = order_id_input for update;
  if not found or target.deleted_at is not null or target.status <> 'paid' then
    raise exception 'Chỉ có thể gắn hóa đơn đã thanh toán và còn hiệu lực.';
  end if;
  if target.customer_id is not distinct from customer_id_input and target.customer_id is not null then
    select * into customer from public.customers where id = customer_id_input;
    return customer;
  end if;
  if target.customer_id is not null then raise exception 'Hóa đơn đã được gắn cho khách hàng khác.'; end if;
  if target.points_redeemed > 0 then raise exception 'Hóa đơn đã phát sinh đổi điểm.'; end if;

  -- For invoices predating the snapshot, use the point settings at linking.
  points_to_credit := target.loyalty_points_available;
  if points_to_credit is null then
    select coalesce(sum(p.loyalty_points_per_unit::numeric * item.quantity), 0) into points_to_credit
    from public.order_items item
    join public.products p on p.id = item.product_id
    where item.order_id = target.id and not item.is_promotion_gift and item.reward_points_cost = 0;
  end if;

  select * into customer from public.customers where id = customer_id_input for update;
  if not found then raise exception 'Không tìm thấy khách hàng.'; end if;
  if customer.points + points_to_credit > 2147483647 then
    raise exception 'Số dư điểm vượt quá giới hạn cho phép.';
  end if;
  update public.customers set points = points + points_to_credit::integer
    where id = customer.id returning * into customer;
  update public.orders set customer_id = customer.id, points_earned = points_to_credit::integer,
    loyalty_points_available = points_to_credit::integer where id = target.id;
  update public.promotion_redemptions set user_id = customer.id where order_id = target.id and user_id is null;
  insert into public.order_audit_events(order_id,actor_id,event_type,details)
    values(target.id,auth.uid(),'customer_linked',jsonb_build_object('customer_id',customer.id,'points_earned',points_to_credit));
  return customer;
end $$;

revoke all on function public.link_order_to_customer(uuid, uuid) from public, anon;
grant execute on function public.link_order_to_customer(uuid, uuid) to authenticated, service_role;

commit;
