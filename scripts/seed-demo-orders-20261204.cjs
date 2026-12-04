// Usage (dry-run): node --env-file=.env scripts/seed-demo-orders-20261204.cjs <reportDir>
// Apply explicitly: node --env-file=.env scripts/seed-demo-orders-20261204.cjs --apply <reportDir>
// No external payment/image calls. Reports omit existing staff names and phone numbers.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const catalog = require('./catalog-20261204.json');
const BATCH = 'DEMO-20261204';
const uuid = (key) => {
  const bytes = createHash('sha256').update(`${BATCH}:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80; bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const AUDIT_ID = uuid('batch-audit');
const TEAM_CODES = Array.from({ length: 8 }, (_, i) => `ITBS2027-${String(i + 1).padStart(2, '0')}`);
const states = ['CREATED', 'PAID', 'FULFILLING', 'DELIVERY_FAILED', 'FULFILLED'];
const shipmentStates = ['ASSIGNED', 'ASSIGNED', 'IN_TRANSIT', 'FAILED', 'DELIVERED'];

function buildPlan(snapshot, now = new Date()) {
  assert(now instanceof Date && Number.isFinite(now.getTime()), 'Invalid reference date');
  assert.equal(snapshot.teams.length, 8, 'Expected eight existing teams');
  const teams = TEAM_CODES.map((code) => {
    const team = snapshot.teams.find((row) => row.code === code && row.is_active);
    assert(team, `Missing active team: ${code}`);
    const members = team.members.filter((member) => ['STAFF', 'MANAGER'].includes(member.role) && member.user?.role === 'STAFF')
      .map((member) => member.user).sort((a, b) => a.id.localeCompare(b.id));
    assert(members.length, `No eligible STAFF in ${code}`);
    return { ...team, members };
  });
  assert.equal(new Set(teams.map((team) => team.id)).size, 8, 'Duplicate team identity');
  const variants = catalog.items.map((item) => {
    const matches = snapshot.variants.filter((row) => row.id === item.variant_id && row.product_id === item.product_id && row.sku === item.sku);
    assert.equal(matches.length, 1, `Missing catalog variant: ${item.sku}`);
    const variant = matches[0];
    assert(Number.isSafeInteger(variant.price_vnd) && variant.price_vnd > 0, `Invalid price: ${item.sku}`);
    assert(/^\d+$/.test(String(variant.price_version)), `Missing price version: ${item.sku}`);
    assert(Number.isSafeInteger(variant.stock) && variant.stock >= 0, `Invalid stock: ${item.sku}`);
    assert(variant.product?.name, `Missing product name: ${item.sku}`);
    return variant;
  });
  const plan = { batch: BATCH, generated_at: new Date(now), orders: [], items: [], shipments: [], payments: [], stock: [], movements: [] };
  const demand = new Map();
  for (let i = 0; i < 100; i++) {
    const team = teams[i % 8];
    const creator = team.members[Math.floor(i / 8) % team.members.length];
    const state = i % 5;
    const id = uuid(`order:${i}`), code = `${BATCH}-${String(i + 1).padStart(3, '0')}`;
    const created = new Date(now.getTime() - 14 * 86400000 + Math.floor(i * 13 * 86400000 / 99));
    const paid = state ? new Date(created.getTime() + 15 * 60000) : null;
    const outcome = new Date(created.getTime() + (state === 4 ? 120 : state === 3 ? 60 : 30) * 60000);
    const updated = state > 1 ? outcome : paid ?? created;
    const lines = Array.from({ length: 1 + i % 2 }, (_, j) => {
      const variant = variants[(i + j) % variants.length], quantity = 1 + (i + j) % 3;
      demand.set(variant.id, (demand.get(variant.id) ?? 0) + quantity);
      return { id: uuid(`item:${i}:${j}`), order_id: id, variant_id: variant.id,
        title_snapshot: variant.product.name, unit_price_vnd: variant.price_vnd, quantity,
        line_total_vnd: variant.price_vnd * quantity, created_at: created, updated_at: created };
    });
    const total = lines.reduce((sum, line) => sum + line.line_total_vnd, 0);
    assert(Number.isSafeInteger(total) && total <= 2147483647, 'Order total exceeds database limit');
    const order = { id, code, order_title: `[DEMO] ${lines[0].title_snapshot}${lines.length > 1 ? ' + 1 mục' : ''}`,
      team_id: team.id, team_assignment_source: 'AUTO', created_by_user_id: creator.id,
      seller_user_id: null, seller_name_snapshot: null, seller_team_name_snapshot: null,
      full_name: `[DEMO] Khách thử ${String(i + 1).padStart(3, '0')}`, phone: '0000000000', email: `demo-${i + 1}@example.invalid`,
      fulfillment_type: (i + Math.floor(i / 8)) % 2 ? 'DELIVERY' : 'PICKUP_SCHOOL',
      address: (i + Math.floor(i / 8)) % 2 ? 'ĐỊA CHỈ DEMO – không giao hàng thực tế' : 'Nhận tại trường – DEMO',
      note: `${BATCH}: dữ liệu thử nghiệm, không thu tiền hoặc giao hàng thật.`,
      quantity: lines.reduce((sum, line) => sum + line.quantity, 0), grand_total_vnd: total,
      payment_method: ['VIETQR', 'CASH', 'MANUAL_TRANSFER'][i % 3], payment_status: state ? 'SUCCESS' : 'PENDING',
      payment_reference: code, order_status: states[state], paid_at: paid,
      fulfilled_at: state === 4 ? outcome : null, delivery_failed_at: state === 3 ? outcome : null,
      delivery_failed_reason: state === 3 ? 'DEMO_CUSTOMER_NO_SHOW' : null, delivery_attempts: state === 3 ? 1 : 0,
      created_at: created, updated_at: updated };
    plan.orders.push(order); plan.items.push(...lines);
    plan.shipments.push({ id: uuid(`shipment:${i}`), order_id: id, status: shipmentStates[state],
      assigned_user_id: creator.id, assigned_name: creator.full_name, assigned_phone: creator.phone ?? null,
      delivered_at: order.fulfilled_at, created_at: created, updated_at: updated });
    if (state) plan.payments.push({ id: uuid(`payment:${i}`), order_id: id, method: order.payment_method,
      status: 'SUCCESS', amount_vnd: total, transaction_id: `${code}-PAY`, reference_code: code,
      provider_payload: { demo: true, batch: BATCH }, paid_at: paid, created_at: paid, updated_at: paid });
  }
  for (const variant of [...variants].sort((a, b) => a.id.localeCompare(b.id))) {
    const quantity = demand.get(variant.id) ?? 0;
    assert(variant.stock >= quantity, `Insufficient stock: ${variant.sku}`);
    plan.stock.push({ variant_id: variant.id, sku: variant.sku, price_vnd: variant.price_vnd, price_version: String(variant.price_version),
      quantity, before: variant.stock, after: variant.stock - quantity });
    plan.movements.push({ id: uuid(`stock:${variant.id}`), variant_id: variant.id, kind: 'SALE', quantity: -quantity,
      reason: `${BATCH}: synthetic orders`, created_at: new Date(now.getTime() - 3600000) });
  }
  plan.audit = { id: AUDIT_ID, action: 'SEED_DEMO_ORDERS', entity: 'orders', entity_id: AUDIT_ID,
    details: { batch: BATCH, count: 100, teams: teams.map((team, i) => ({ code: team.code, count: i < 4 ? 13 : 12 })),
      stock_delta: Object.fromEntries(plan.stock.map((row) => [row.variant_id, -row.quantity])) }, created_at: new Date(now) };
  return plan;
}

function isBatch(audit) {
  if (!audit) return false;
  assert(audit.action === 'SEED_DEMO_ORDERS' && audit.details?.batch === BATCH, 'Batch audit identity collision');
  return true;
}

async function applyPlan(prisma, plan) {
  try {
    return await prisma.$transaction(async (tx) => {
      if (isBatch(await tx.audit_logs.findUnique({ where: { id: AUDIT_ID } }))) return { applied: false, batch: BATCH };
      // The unique marker is reserved first; any failure rolls it back with all inventory and rows.
      await tx.audit_logs.create({ data: plan.audit });
      assert.equal(await tx.orders.count({ where: { code: { startsWith: BATCH } } }), 0, 'Demo order prefix collision without batch audit');
      assert.equal(await tx.payments.count({ where: { transaction_id: { startsWith: BATCH } } }), 0, 'Demo transaction prefix collision without batch audit');
      // Revalidate and retain membership/role/team eligibility until this transaction commits.
      const eligible = await tx.$queryRaw`
        SELECT t.id AS team_id, u.id AS user_id FROM teams t
        JOIN team_members m ON m.team_id = t.id JOIN users u ON u.id = m.user_id
        WHERE t.code = ANY(${TEAM_CODES}::text[]) AND t.is_active = TRUE
          AND m.role IN ('STAFF', 'MANAGER') AND u.role = 'STAFF'
        FOR SHARE OF t, m, u`;
      const assignments = new Set(eligible.map((row) => `${row.team_id}:${row.user_id}`));
      assert(plan.orders.every((order) => assignments.has(`${order.team_id}:${order.created_by_user_id}`)), 'Creator membership changed; rerun dry-run');
      for (const row of plan.stock) {
        const changed = await tx.product_variants.updateMany({ where: { id: row.variant_id, sku: row.sku,
          price_vnd: row.price_vnd, price_version: BigInt(row.price_version), stock: { gte: row.quantity } }, data: { stock: { decrement: row.quantity } } });
        assert.equal(changed.count, 1, `Stock changed; rerun dry-run: ${row.sku}`);
      }
      for (const [table, data] of [['orders', plan.orders], ['order_items', plan.items], ['shipments', plan.shipments], ['payments', plan.payments], ['stock_movements', plan.movements]]) {
        const created = await tx[table].createMany({ data });
        assert.equal(created.count, data.length, `Incomplete demo insert: ${table}`);
      }
      return { applied: true, batch: BATCH, orders: plan.orders.length, payments: plan.payments.length };
    }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 120000 });
  } catch (error) {
    // A concurrent winner may commit while this serializable transaction is rejected.
    if (['P2002', 'P2034'].includes(error.code) && isBatch(await prisma.audit_logs.findUnique({ where: { id: AUDIT_ID } }))) return { applied: false, batch: BATCH };
    throw error;
  }
}

function parseArgs(args) {
  const positional = args.filter((arg) => arg !== '--apply');
  assert(positional.length === 1 && !positional[0].startsWith('--') && args.filter((arg) => arg === '--apply').length <= 1,
    'Usage: node --env-file=.env scripts/seed-demo-orders-20261204.cjs [--apply] <reportDir>');
  return { apply: args.includes('--apply'), reportDir: positional[0] };
}
const reportPlan = (plan) => ({ ...plan, shipments: plan.shipments.map(({ assigned_name, assigned_phone, ...row }) => row) });
function safeError(error, databaseUrl = process.env.DATABASE_URL) {
  let message = String(error.message ?? error);
  if (databaseUrl) message = message.split(databaseUrl).join('[redacted database URL]');
  return message.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[redacted database URL]');
}
async function readSnapshot(prisma) {
  const [teams, variants, orders, demoOrders, payments, demoPayments, shipments] = await Promise.all([
    prisma.teams.findMany({ where: { code: { in: TEAM_CODES }, is_active: true }, select: {
      id: true, code: true, name: true, is_active: true,
      members: { select: { role: true, user: { select: { id: true, full_name: true, phone: true, role: true } } } },
    } }),
    prisma.product_variants.findMany({ where: { id: { in: catalog.items.map((item) => item.variant_id) } }, select: {
      id: true, product_id: true, sku: true, price_vnd: true, price_version: true, stock: true, product: { select: { name: true } },
    } }),
    prisma.orders.count(), prisma.orders.count({ where: { code: { startsWith: BATCH } } }), prisma.payments.count(),
    prisma.payments.count({ where: { transaction_id: { startsWith: BATCH } } }), prisma.shipments.count(),
  ]);
  return { teams, variants, counts: { orders, demoOrders, payments, demoPayments, shipments } };
}
async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    await fs.mkdir(options.reportDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const write = (name, value) => fs.writeFile(path.join(options.reportDir, `${name}-${stamp}.json`), JSON.stringify(value,
      (_key, item) => typeof item === 'bigint' ? item.toString() : item, 2) + '\n', { mode: 0o600 });
    if (isBatch(await prisma.audit_logs.findUnique({ where: { id: AUDIT_ID } }))) {
      const result = { mode: options.apply ? 'apply' : 'dry-run', batch: BATCH, applied: false, reason: 'Batch already applied; existing rows and stock preserved' };
      await write('result', result); console.log(JSON.stringify(result)); return;
    }
    const snapshot = await readSnapshot(prisma);
    assert.equal(snapshot.counts.demoOrders, 0, 'Demo order prefix collision without batch audit');
    assert.equal(snapshot.counts.demoPayments, 0, 'Demo transaction prefix collision without batch audit');
    const plan = buildPlan(snapshot);
    await write('before', { counts: snapshot.counts, catalog: snapshot.variants.map(({ product, ...row }) => row) });
    await write('plan', reportPlan(plan));
    const result = options.apply ? await applyPlan(prisma, plan) : { applied: false, batch: BATCH, orders: 100 };
    await write('result', { mode: options.apply ? 'apply' : 'dry-run', ...result });
    console.log(JSON.stringify({ mode: options.apply ? 'apply' : 'dry-run', ...result, stock: plan.stock }));
  } finally { await prisma.$disconnect(); }
}
module.exports = { BATCH, AUDIT_ID, buildPlan, applyPlan, parseArgs, reportPlan, safeError };
if (require.main === module) main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
