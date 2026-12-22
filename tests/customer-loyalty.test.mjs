import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const readSql = async (path) => (await readFile(new URL(`../supabase/${path}`, import.meta.url), "utf8"))
  .replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

test("product points, late invoice linking, and reversals run together in PostgreSQL", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  const admin = randomUUID(), editor = randomUUID(), reader = randomUUID();
  const customer = randomUUID(), otherCustomer = randomUUID();
  const query = async (sql, args = []) => (await db.query(sql, args)).rows;
  const one = async (sql, args = []) => (await query(sql, args))[0];
  const points = async () => (await one("select points from public.customers where id=$1", [customer])).points;
  const link = (id, customerId = customer) => one("select * from public.link_order_to_customer($1,$2)", [id, customerId]);
  async function saveProduct(payload) {
    const variants = await Promise.all(payload.variants.map(async (variant) => {
      const stock = await one("select stock_quantity,shelf_quantity from public.product_variants where id=$1", [variant.id]);
      return stock ? { ...variant, ...stock, expected_stock_quantity: stock.stock_quantity } : variant;
    }));
    return query("select public.save_product_engine($1::jsonb)", [JSON.stringify({ ...payload, variants })]);
  }
  const sale = (items, customerId = null) => one(
    "select * from public.create_pos_order($1,1000000,$2,$3,0,$4::jsonb,null,'cash',null,null)",
    [admin, randomUUID(), customerId, JSON.stringify(items)],
  );

  async function actor(id) {
    await db.exec("reset role");
    await query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: id, role: "authenticated" })]);
    await db.exec("set local role authenticated; set local row_security=on");
  }

  async function scenario(work, user = admin) {
    await db.exec("begin");
    try { await actor(user); await work(); }
    finally { await db.exec("rollback; reset role"); }
  }

  async function rejected(work, pattern) {
    await db.exec("savepoint expected_failure");
    try { await assert.rejects(work(), pattern); }
    finally { await db.exec("rollback to savepoint expected_failure; release savepoint expected_failure"); }
  }

  function product(name, options = {}) {
    const id = randomUUID();
    return {
      id, name, slug: id, status: "active", specifications: [], variant_attributes: [], images: [],
      variants: [{ id: randomUUID(), sku: id, base_price: 100000, stock_quantity: 40, shelf_quantity: 40,
        is_default: true, is_active: true, value_ids: [] }],
      ...options,
    };
  }
  const regular = product("Regular"), reward = product("Reward", { is_reward: true, reward_points_cost: 15 });
  const item = (p, quantity) => ({ variant_id: p.variants[0].id, quantity });
  let legacyInvoice, originalMemberInvoice;

  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key,email text,phone text,raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb) $$;
      grant usage on schema auth to anon,authenticated,service_role;
      grant execute on all functions in schema auth to anon,authenticated,service_role;`);
    const schema = await readSql("schema.sql");
    const migration = await readSql("migrations/202612220002_product_loyalty_points.sql");
    const bulkMigration = await readSql("migrations/202612220003_bulk_product_loyalty_points.sql");
    const variantMigration = await readSql("migrations/202612220004_variant_loyalty_points.sql");
    assert.ok(schema.includes(migration));
    assert.ok(schema.includes(bulkMigration));
    assert.ok(schema.includes(variantMigration));
    await db.exec(schema.slice(0, schema.lastIndexOf(migration)));
    for (const id of [admin, editor, reader]) await query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@test.invalid`]);
    await db.exec(`insert into public.app_roles(name,code,permissions) values
      ('Customer editor','loyalty-editor',array['customers','customers.update','customers.purchase-history.view']),
      ('Customer reader','loyalty-reader',array['customers','customers.purchase-history.view']);`);
    for (const [id, role] of [[admin, "admin"], [editor, "loyalty-editor"], [reader, "loyalty-reader"]]) {
      await query("update public.profiles set is_active=true, role_id=(select id from public.app_roles where code=$2) where id=$1", [id, role]);
    }
    await query("insert into public.customers(id,name,points) values($1,'Customer',20),($2,'Other',0)", [customer, otherCustomer]);
    await db.exec("begin");
    await actor(admin);
    await saveProduct(regular);
    await saveProduct(reward);
    originalMemberInvoice = await sale([item(regular, 1)], customer);
    legacyInvoice = await sale([item(regular, 2)]);
    await db.exec("commit; reset role");
    await db.exec(migration); await db.exec(migration);
    await db.exec(bulkMigration); await db.exec(bulkMigration);
    await db.exec(variantMigration); await db.exec(variantMigration);
    assert.equal(await points(), 21);
    assert.deepEqual(await one("select points_earned,loyalty_points_available from public.orders where id=$1", [originalMemberInvoice.id]), {
      points_earned: 1, loyalty_points_available: null,
    });

    await t.test("configured quantities earn points, and redeemed rewards and promotion gifts earn zero", () => scenario(async () => {
      await saveProduct({ ...regular, loyalty_points_per_unit: 3 });
      await saveProduct({ ...reward, loyalty_points_per_unit: 7 });
      await query(`insert into public.promotions(name,trigger_type,discount_type,discount_value,buy_variant_id,buy_quantity,gift_quantity)
        values('Gift','automatic','buy_x_get_y',0,$1,2,1)`, [regular.variants[0].id]);
      const order = await sale([item(regular, 2), item(reward, 1)], customer);
      assert.equal(order.points_earned, 6);
      assert.equal(order.points_redeemed, 15);
      assert.equal(order.loyalty_points_available, 6);
      assert.equal(await points(), 12);
      assert.equal((await query("select id from public.order_items where order_id=$1 and is_promotion_gift", [order.id])).length, 1);
      const paidReward = await sale([item(reward, 1)], customer);
      assert.equal(paidReward.points_redeemed, 0);
      assert.equal(paidReward.points_earned, 7);
      await saveProduct(regular);
      assert.equal((await sale([item(regular, 1)], customer)).points_earned, 3);
      await rejected(() => saveProduct({ ...regular, loyalty_points_per_unit: -1 }), /check constraint/);
    }));

    await t.test("anonymous checkout snapshots the rate and a linked invoice credits only once even after a rate change", () => scenario(async () => {
      await saveProduct({ ...regular, loyalty_points_per_unit: 4 });
      const anonymous = await sale([item(regular, 2)]);
      assert.equal(anonymous.points_earned, 0);
      assert.equal(anonymous.loyalty_points_available, 8);
      await saveProduct({ ...regular, loyalty_points_per_unit: 5 });
      await actor(reader);
      await rejected(() => link(anonymous.id), /không có quyền/);
      assert.equal((await query("update public.customers set points=100 where id=$1 returning id", [customer])).length, 0);
      await actor(editor);
      assert.equal((await link(anonymous.id)).points, 29);
      assert.equal((await link(anonymous.id)).points, 29);
      await rejected(() => link(anonymous.id, otherCustomer), /khách hàng khác/);
      assert.equal((await one("select points_earned from public.orders where id=$1", [anonymous.id])).points_earned, 8);
      assert.equal((await link(legacyInvoice.id)).points, 39);
      await query("update public.customers set points=42 where id=$1 and points=39", [customer]);
      assert.equal(await points(), 42);
      await actor(admin);
      assert.equal((await query("select * from public.order_audit_events where order_id=$1 and event_type='customer_linked'", [anonymous.id])).length, 1);
      await query("select public.cancel_pos_order($1,'Test cancellation')", [anonymous.id]);
      assert.equal(await points(), 34);
      await rejected(() => link(anonymous.id), /còn hiệu lực/);
      await query("select public.restore_cancelled_orders($1::uuid[])", [[anonymous.id]]);
      assert.equal(await points(), 42);
    }));

    await t.test("an invoice earned at zero retains that snapshot when linked after configuration", () => scenario(async () => {
      const anonymous = await sale([item(regular, 2)]);
      assert.equal(anonymous.loyalty_points_available, 0);
      await saveProduct({ ...regular, loyalty_points_per_unit: 9 });
      assert.equal((await link(anonymous.id)).points, 21);
    }));

    await t.test("bulk product point edits are atomic, permission-gated and safe to retry", () => scenario(async () => {
      const changes = [regular, reward].sort((first, second) => first.id.localeCompare(second.id))
        .map((p, index) => ({ product_id: p.id, points: index + 3, expected_points: 0 }));
      const setPoints = (updates = changes) => query("select public.set_product_loyalty_points($1::jsonb)", [JSON.stringify(updates)]);
      const productPoints = async (id) => (await one("select loyalty_points_per_unit from public.products where id=$1", [id])).loyalty_points_per_unit;

      await actor(editor);
      await rejected(setPoints, /không có quyền sửa điểm/);
      await actor(admin);
      await rejected(() => setPoints([...changes, changes[0]]), /bị trùng/);
      await rejected(() => setPoints([changes[0], { ...changes[1], expected_points: 1 }]), /vừa thay đổi/);
      assert.equal(await productPoints(changes[0].product_id), 0, "A conflict rolls back earlier rows too");
      await rejected(() => setPoints([changes[0], { ...changes[1], points: -1 }]), /số nguyên không âm/);
      await setPoints();
      await setPoints();
      for (const change of changes) assert.equal(await productPoints(change.product_id), change.points);
      assert.equal((await sale([item(regular, 1)], customer)).points_earned, await productPoints(regular.id));
    }));

    await t.test("SKU overrides earn independently, support explicit zero and inheritance, and preserve invoice snapshots", () => scenario(async () => {
      const first = regular.variants[0];
      const second = { ...first, id: randomUUID(), sku: "SECOND-SKU", is_default: false };
      const configuredProduct = { ...regular, loyalty_points_per_unit: 3, variants: [first, second] };
      await saveProduct(configuredProduct);
      const setSkuPoints = (updates) => query("select public.set_variant_loyalty_points($1::jsonb)", [JSON.stringify(updates)]);
      const update = (variant, points, expected_points = null) => ({ variant_id: variant.id, points, expected_points });
      const both = [update(first, 7), update(second, 0)];
      await actor(editor);
      await rejected(() => setSkuPoints(both), /không có quyền sửa điểm/);
      await actor(admin);
      await setSkuPoints(both);
      await setSkuPoints(both);
      await rejected(() => setSkuPoints([update(first, 8)]), /vừa thay đổi/);
      await saveProduct(configuredProduct);

      const lines = [{ variant_id: first.id, quantity: 2 }, { variant_id: second.id, quantity: 3 }];
      const memberOrder = await sale(lines, customer);
      assert.equal(memberOrder.points_earned, 14);
      const anonymousOrder = await sale(lines);
      assert.equal(anonymousOrder.loyalty_points_available, 14);
      await setSkuPoints([update(first, 9, 7), update(second, null, 0)]);
      assert.equal((await sale(lines, customer)).points_earned, 27);
      assert.equal((await link(anonymousOrder.id, otherCustomer)).points, 14);
      assert.equal((await link(legacyInvoice.id, otherCustomer)).points, 32, "A pre-snapshot invoice uses the current SKU rate");
    }));
  } finally {
    await db.close();
  }
});
