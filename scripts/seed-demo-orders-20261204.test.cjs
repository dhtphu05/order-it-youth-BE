const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan, applyPlan, BATCH, AUDIT_ID, parseArgs, reportPlan, safeError } = require('./seed-demo-orders-20261204.cjs');
const catalog = require('./catalog-20261204.json');
const NOW = new Date('2026-12-04T15:30:00Z');
const fixture = () => ({
  teams: Array.from({ length: 8 }, (_, index) => ({
    id: `team-${index}`, code: `ITBS2027-${String(index + 1).padStart(2, '0')}`, name: `Nhóm ${index + 1}`, is_active: true,
    members: Array.from({ length: index % 2 ? 10 : 11 }, (_, member) => ({ role: 'STAFF', user: {
      id: `user-${index}-${String(member).padStart(2, '0')}`, full_name: `Existing staff ${index}-${member}`, phone: '0901234567', role: 'STAFF',
    } })),
  })),
  variants: catalog.items.map((item) => ({ id: item.variant_id, product_id: item.product_id, sku: item.sku, price_vnd: item.price_vnd, price_version: '1700000000', stock: 1000, product: { name: item.name } })),
});

test('plans exactly 100 deterministic orders balanced across existing teams and round-robin creators', () => {
  const snapshot = fixture();
  const original = JSON.stringify(snapshot);
  const plan = buildPlan(snapshot, NOW);
  assert.equal(plan.orders.length, 100);
  assert.deepEqual(buildPlan(snapshot, NOW), plan);
  assert.equal(JSON.stringify(snapshot), original);
  assert.equal(new Set(plan.orders.map((row) => row.id)).size, 100);
  assert.ok(plan.orders.every((row) => /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.id)));
  assert.equal(new Set(plan.orders.map((row) => row.code)).size, 100);
  for (let team = 0; team < 8; team++) {
    const orders = plan.orders.filter((order) => order.team_id === snapshot.teams[team].id);
    assert.equal(orders.length, team < 4 ? 13 : 12);
    assert.equal(new Set(orders.map((order) => order.fulfillment_type)).size, 2);
    assert.equal(new Set(orders.map((order) => order.order_status)).size, 5);
    orders.forEach((order, index) => {
      const creator = snapshot.teams[team].members[index % snapshot.teams[team].members.length].user;
      assert.equal(order.created_by_user_id, creator.id);
      const shipment = plan.shipments.find((row) => row.order_id === order.id);
      assert.equal(shipment.assigned_user_id, creator.id);
      assert.equal(shipment.assigned_name, creator.full_name);
      assert.equal(order.team_assignment_source, 'AUTO');
      assert.equal(order.seller_user_id, null);
      assert.equal(order.seller_name_snapshot, null);
      assert.match(order.code, /^DEMO-20261204-\d{3}$/);
      assert.match(order.order_title, /DEMO/);
      assert.match(order.note, /DEMO/);
      assert.equal(order.phone, '0000000000');
      assert.match(order.email, /@example\.invalid$/);
    });
  }
});

test('uses actual catalog prices, coherent payment/shipment states and signed inventory deltas', () => {
  const snapshot = fixture();
  const plan = buildPlan(snapshot, NOW);
  const states = { CREATED: ['PENDING', 'ASSIGNED'], PAID: ['SUCCESS', 'ASSIGNED'], FULFILLING: ['SUCCESS', 'IN_TRANSIT'], DELIVERY_FAILED: ['SUCCESS', 'FAILED'], FULFILLED: ['SUCCESS', 'DELIVERED'] };
  const demand = {};
  for (const order of plan.orders) {
    const items = plan.items.filter((item) => item.order_id === order.id);
    assert.ok(items.length >= 1 && items.length <= 2);
    assert.equal(order.quantity, items.reduce((sum, item) => sum + item.quantity, 0));
    assert.equal(order.grand_total_vnd, items.reduce((sum, item) => sum + item.line_total_vnd, 0));
    for (const item of items) {
      assert.ok(item.quantity >= 1 && item.quantity <= 3);
      assert.equal(item.unit_price_vnd, snapshot.variants.find((variant) => variant.id === item.variant_id).price_vnd);
      assert.equal(item.line_total_vnd, item.unit_price_vnd * item.quantity);
      demand[item.variant_id] = (demand[item.variant_id] || 0) + item.quantity;
    }
    assert.equal(order.payment_status, states[order.order_status][0]);
    assert.equal(plan.shipments.find((row) => row.order_id === order.id).status, states[order.order_status][1]);
    const payments = plan.payments.filter((row) => row.order_id === order.id);
    assert.equal(payments.length, order.order_status === 'CREATED' ? 0 : 1);
    if (payments.length) {
      assert.equal(payments[0].amount_vnd, order.grand_total_vnd);
      assert.equal(payments[0].status, 'SUCCESS');
      assert.equal(payments[0].provider_payload.demo, true);
      assert.equal(payments[0].provider_payload.batch, BATCH);
      assert.match(payments[0].transaction_id, /^DEMO-20261204-/);
    }
  }
  assert.equal(plan.payments.length, 80);
  assert.equal(new Set(plan.payments.map((row) => row.transaction_id)).size, 80);
  assert.equal(new Set(plan.orders.map((row) => row.fulfillment_type)).size, 2);
  assert.equal(new Set(plan.orders.map((row) => row.payment_method)).size, 3);
  assert.deepEqual(Object.fromEntries(plan.stock.map((row) => [row.variant_id, row.quantity])), demand);
  for (const movement of plan.movements) {
    assert.equal(movement.kind, 'SALE');
    assert.equal(movement.quantity, -demand[movement.variant_id]);
  }
});

test('all timestamps are past UTC instants in the last 14 days and follow the lifecycle', () => {
  const plan = buildPlan(fixture(), NOW);
  for (const rows of [plan.orders, plan.items, plan.shipments, plan.payments, plan.movements]) for (const row of rows) {
    for (const [key, value] of Object.entries(row)) if (key.endsWith('_at') && value) {
      assert.ok(value instanceof Date, key);
      assert.ok(value <= NOW && value >= new Date(NOW - 14 * 86400000), key);
    }
  }
  for (const order of plan.orders) {
    if (order.paid_at) assert.ok(order.paid_at > order.created_at);
    if (order.fulfilled_at) assert.ok(order.fulfilled_at > order.paid_at);
    if (order.delivery_failed_at) assert.ok(order.delivery_failed_at > order.paid_at);
    const shipment = plan.shipments.find((row) => row.order_id === order.id);
    assert.deepEqual(shipment.delivered_at, order.fulfilled_at);
  }
});

test('rejects missing/inactive teams, invalid/missing staff, catalog or insufficient inventory', () => {
  for (const change of [
    (data) => data.teams.pop(),
    (data) => { data.teams[0].is_active = false; },
    (data) => { data.teams[0].members = []; },
    (data) => { data.teams[0].members.forEach((member) => { member.user.role = 'ADMIN'; }); },
    (data) => { data.teams[0].members.forEach((member) => { member.role = 'VIEWER'; }); },
    (data) => data.variants.pop(),
    (data) => { data.variants[0].price_vnd = -1; },
    (data) => { delete data.variants[0].price_version; },
    (data) => { data.variants[0].stock = 0; },
  ]) {
    const data = fixture(); change(data);
    assert.throws(() => buildPlan(data, NOW));
  }
  assert.throws(() => buildPlan(fixture(), new Date('invalid')));
});

function database({ existing = false, collision = false, paymentCollision = false, shortage = false, revoked = false } = {}) {
  const events = [];
  let audit = existing ? { id: AUDIT_ID, action: 'SEED_DEMO_ORDERS', details: { batch: BATCH } } : null;
  const tx = { audit_logs: {
    findUnique: async () => audit,
    create: async ({ data }) => { events.push('audit'); audit = data; },
  }, orders: { count: async () => collision ? 1 : 0 }, payments: { count: async () => paymentCollision ? 1 : 0 },
  $queryRaw: async () => revoked ? [] : fixture().teams.flatMap((team) => team.members.map((member) => ({ team_id: team.id, user_id: member.user.id }))),
  product_variants: { updateMany: async ({ where, data }) => {
    events.push({ stock: where, data }); return { count: shortage ? 0 : 1 };
  } } };
  for (const name of ['orders', 'order_items', 'shipments', 'payments', 'stock_movements']) {
    tx[name] = { ...tx[name], createMany: async ({ data }) => { events.push({ table: name, count: data.length }); return { count: data.length }; } };
  }
  const prisma = { audit_logs: tx.audit_logs, $transaction: async (work, options) => {
    assert.equal(options.isolationLevel, 'Serializable'); assert.equal(options.timeout, 120000);
    const before = audit;
    try { return await work(tx); } catch (error) { audit = before; events.push('rollback'); throw error; }
  } };
  return { prisma, events, audit: () => audit };
}

test('reserves the audit before writes, aggregates conditional stock and creates all rows once', async () => {
  const plan = buildPlan(fixture(), NOW);
  const db = database();
  const result = await applyPlan(db.prisma, plan);
  assert.equal(result.applied, true);
  assert.equal(db.events[0], 'audit');
  assert.equal(db.events.filter((event) => event.stock).length, 7);
  for (const row of plan.stock) assert.ok(db.events.some((event) => event.stock?.id === row.variant_id && event.stock.stock.gte === row.quantity
    && event.stock.price_vnd === row.price_vnd && event.stock.price_version === BigInt(row.price_version) && event.data.stock.decrement === row.quantity));
  assert.deepEqual(db.events.filter((event) => event.table).map((event) => [event.table, event.count]), [['orders', 100], ['order_items', 150], ['shipments', 100], ['payments', 80], ['stock_movements', 7]]);
  const firstEvents = db.events.length;
  assert.equal((await applyPlan(db.prisma, { ...plan, orders: [] })).applied, false);
  assert.equal(db.events.length, firstEvents);
});

test('an existing batch remains a no-op even if demo rows were removed; collisions and shortage roll back', async () => {
  const plan = buildPlan(fixture(), NOW);
  const existing = database({ existing: true, collision: true, shortage: true });
  assert.equal((await applyPlan(existing.prisma, plan)).applied, false);
  assert.deepEqual(existing.events, []);
  for (const options of [{ collision: true }, { paymentCollision: true }, { shortage: true }, { revoked: true }]) {
    const db = database(options);
    await assert.rejects(applyPlan(db.prisma, plan));
    assert.equal(db.audit(), null);
    assert.equal(db.events.at(-1), 'rollback');
    assert.equal(db.events.some((event) => event.table), false);
  }
});

test('concurrent unique/serialization conflicts only become no-op when the committed marker exists', async () => {
  const plan = buildPlan(fixture(), NOW);
  for (const code of ['P2002', 'P2034']) {
    const error = Object.assign(new Error('concurrent'), { code });
    const prisma = { $transaction: async () => { throw error; }, audit_logs: { findUnique: async () => ({ action: 'SEED_DEMO_ORDERS', details: { batch: BATCH } }) } };
    assert.equal((await applyPlan(prisma, plan)).applied, false);
    prisma.audit_logs.findUnique = async () => null;
    await assert.rejects(applyPlan(prisma, plan), error);
  }
});

test('rejects an unrelated audit at the reserved identity and propagates non-concurrency failures', async () => {
  const plan = buildPlan(fixture(), NOW);
  const db = database();
  db.prisma.audit_logs.findUnique = async () => ({ action: 'OTHER', details: { batch: 'other' } });
  await assert.rejects(applyPlan(db.prisma, plan), /audit identity collision/);
  assert.equal(db.events.some((event) => event.stock || event.table), false);
  const error = new Error('database unavailable');
  await assert.rejects(applyPlan({ $transaction: async () => { throw error; } }, plan), error);
});

test('CLI defaults to dry-run, requires a report directory and redacts account snapshots/errors', () => {
  assert.deepEqual(parseArgs(['reports']), { apply: false, reportDir: 'reports' });
  assert.deepEqual(parseArgs(['--apply', 'reports']), { apply: true, reportDir: 'reports' });
  for (const args of [[], ['--apply'], ['--unknown', 'reports'], ['reports', 'extra']]) assert.throws(() => parseArgs(args));
  const report = JSON.stringify(reportPlan(buildPlan(fixture(), NOW)));
  assert.ok(!report.includes('0901234567'));
  assert.ok(!report.includes('Existing staff'));
  const url = 'postgresql://username:password@privatehost:5432/database';
  assert.ok(!safeError(new Error(`Failure ${url}`), url).includes('password'));
  assert.ok(!safeError(new Error('postgresql://other:secret@db:5432/private')).includes('secret'));
});
