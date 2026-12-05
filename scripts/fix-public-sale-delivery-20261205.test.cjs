const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { main } = require('./fix-public-sale-delivery-20261205.cjs');

const fixtures = () => [
  { id: '00000000-0000-4000-8000-000000000001', code: 'PUBLIC1', seller_name_snapshot: 'TNV', fulfillment_type: 'PICKUP_SCHOOL', payment_status: 'SUCCESS', payment_method: 'CASH', order_status: 'FULFILLED', grand_total_vnd: 15000, updated_at: new Date('2026-12-01'), phone: 'PRIVATE_PHONE', address: 'Mua tại quầy' },
  { id: '00000000-0000-4000-8000-000000000002', code: 'PICKUP2', seller_name_snapshot: null, fulfillment_type: 'PICKUP_SCHOOL', payment_status: 'PENDING', order_status: 'CREATED', grand_total_vnd: 30000 },
  { id: '00000000-0000-4000-8000-000000000003', code: 'DELIVERY3', seller_name_snapshot: 'TNV', fulfillment_type: 'DELIVERY', payment_status: 'PENDING', order_status: 'CREATED', grand_total_vnd: 45000 },
];

function database(initial, options = {}) {
  let rows = structuredClone(initial);
  const events = [];
  const selected = (row, select) => Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]]));
  const candidates = () => rows.filter((row) => row.seller_name_snapshot !== null && row.seller_name_snapshot !== undefined && row.fulfillment_type === 'PICKUP_SCHOOL');
  const prisma = {
    orders: { findMany: async ({ where, select }) => {
      events.push('read');
      if (where.id) return rows.filter((row) => where.id.in.includes(row.id)).map((row) => selected(row, select));
      assert.deepEqual(where, { seller_name_snapshot: { not: null }, fulfillment_type: 'PICKUP_SCHOOL' });
      return candidates().map((row) => selected(row, select));
    } },
    $queryRaw: async (strings) => {
      events.push('lock');
      const sql = strings.join('');
      assert.match(sql, /seller_name_snapshot\s+IS NOT NULL/i);
      assert.match(sql, /fulfillment_type\s*=\s*'PICKUP_SCHOOL'/i);
      assert.match(sql, /FOR UPDATE/i);
      return candidates().map(({ seller_name_snapshot, phone, address, ...row }) => row);
    },
    $executeRaw: async (strings, id) => {
      events.push('write');
      const sql = strings.join('?');
      assert.match(sql, /UPDATE\s+orders\s+SET\s+fulfillment_type\s*=\s*'DELIVERY'::fulfillment_type\s+WHERE/i);
      assert.match(sql, /seller_name_snapshot\s+IS NOT NULL/i);
      assert.match(sql, /fulfillment_type\s*=\s*'PICKUP_SCHOOL'/i);
      assert.doesNotMatch(sql, /updated_at\s*=/i);
      await options.beforeWrite?.();
      if (options.zeroAffected) return 0;
      let count = 0;
      rows = rows.map((row) => {
        if (row.id !== id || row.seller_name_snapshot == null || row.fulfillment_type !== 'PICKUP_SCHOOL') return row;
        count += 1;
        return { ...row, fulfillment_type: 'DELIVERY' };
      });
      return count;
    },
    $transaction: async (work, transactionOptions) => {
      events.push('transaction');
      assert.equal(transactionOptions.isolationLevel, 'Serializable');
      const before = structuredClone(rows);
      try { return await work(prisma); } catch (error) { rows = before; throw error; }
    },
  };
  return { prisma, events, rows: () => structuredClone(rows) };
}

async function reports(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'delivery-fix-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('default dry-run selects only old public-sale pickup orders and does not write or leak customer data', async (t) => {
  const dir = await reports(t), initial = fixtures(), db = database(initial);
  const result = await main([dir], { prisma: db.prisma, log: () => {} });
  assert.equal(result.mode, 'dry-run');
  assert.equal(result.matched, 1);
  assert.equal(result.changed, 0);
  assert.deepEqual(db.rows(), initial);
  assert.deepEqual(db.events, ['read']);
  for (const name of await fs.readdir(dir)) {
    const content = await fs.readFile(path.join(dir, name), 'utf8');
    assert.doesNotMatch(content, /PRIVATE_PHONE|Mua tại quầy|seller_name_snapshot|payment_status/);
    assert.equal((await fs.stat(path.join(dir, name))).mode & 0o777, 0o600);
  }
});

test('apply saves the backup first and only changes fulfillment, preserving paid delivery, inventory metadata and genuine pickup', async (t) => {
  const dir = await reports(t), initial = fixtures();
  const db = database(initial, { beforeWrite: async () => {
    const name = (await fs.readdir(dir)).find((value) => value.startsWith('delivery-before-'));
    assert.ok(name, 'Backup must exist before the first update');
    const before = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
    assert.deepEqual(before, [{ id: initial[0].id, code: 'PUBLIC1', fulfillment_type: 'PICKUP_SCHOOL' }]);
  } });
  const result = await main([dir, '--apply'], { prisma: db.prisma, log: () => {} });
  assert.equal(result.mode, 'apply');
  assert.equal(result.matched, 1);
  assert.equal(result.changed, 1);
  assert.deepEqual(db.rows(), initial.map((row, index) => index === 0 ? { ...row, fulfillment_type: 'DELIVERY' } : row));
  assert.ok(db.events.indexOf('lock') < db.events.indexOf('write'));
});

test('a second apply is idempotent and never writes an already-correct order', async (t) => {
  const dir = await reports(t), db = database(fixtures());
  await main([dir, '--apply'], { prisma: db.prisma, log: () => {} });
  const firstRows = db.rows(), writes = db.events.filter((event) => event === 'write').length;
  const again = await main([dir, '--apply'], { prisma: db.prisma, log: () => {} });
  assert.equal(again.matched, 0);
  assert.equal(again.changed, 0);
  assert.deepEqual(db.rows(), firstRows);
  assert.equal(db.events.filter((event) => event === 'write').length, writes);
});

test('a lost conditional update aborts and rolls back instead of claiming success', async (t) => {
  const dir = await reports(t), initial = fixtures(), db = database(initial, { zeroAffected: true });
  await assert.rejects(main([dir, '--apply'], { prisma: db.prisma, log: () => {} }), /changed|update/i);
  assert.deepEqual(db.rows(), initial);
});

test('arguments require an absolute report directory and only accept explicit --apply', async () => {
  const db = database(fixtures());
  for (const args of [[], ['relative'], ['/tmp/report', '--force'], ['/tmp/report', '--apply', 'extra']]) {
    await assert.rejects(main(args, { prisma: db.prisma, log: () => {} }), /Usage|absolute/i);
  }
  assert.deepEqual(db.events, []);
});
