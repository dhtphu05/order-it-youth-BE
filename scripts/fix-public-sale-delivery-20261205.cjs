// Usage: node --env-file=.env scripts/fix-public-sale-delivery-20261205.cjs <absolute-report-dir> [--apply]
// Defaults to a read-only dry-run. The only order column changed is fulfillment_type.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { safeError } = require('./import-catalog-cutouts-20261205.cjs');

const batch = 'public-sale-delivery-20261205';
const candidateWhere = { seller_name_snapshot: { not: null }, fulfillment_type: 'PICKUP_SCHOOL' };
const select = {
  id: true, code: true, fulfillment_type: true, order_status: true, payment_status: true,
  payment_method: true, grand_total_vnd: true, updated_at: true, paid_at: true,
  fulfilled_at: true, cancelled_at: true, delivery_failed_at: true, delivery_attempts: true,
  stock_restored_at: true,
};
const backupRows = (rows) => rows.map(({ id, code, fulfillment_type }) => ({ id, code, fulfillment_type }));
const withoutFulfillment = (rows) => rows.map(({ fulfillment_type, ...rest }) => rest);

async function main(args = process.argv.slice(2), dependencies = {}) {
  const [reportDir, flag] = args;
  assert(args.length >= 1 && args.length <= 2 && reportDir && path.isAbsolute(reportDir)
    && (!flag || flag === '--apply'), 'Usage: provide an absolute report directory and optional --apply');
  const apply = flag === '--apply';
  await fs.mkdir(reportDir, { recursive: true, mode: 0o700 });
  const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const write = (name, value) => fs.writeFile(path.join(reportDir, `delivery-${name}-${stamp}.json`),
    JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  const prisma = dependencies.prisma ?? new (require('@prisma/client').PrismaClient)();
  try {
    let before;
    if (apply) {
      before = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw`
          SELECT id, code, fulfillment_type FROM orders
          WHERE seller_name_snapshot IS NOT NULL AND fulfillment_type = 'PICKUP_SCHOOL'::fulfillment_type
          ORDER BY id FOR UPDATE
        `;
        const where = { id: { in: locked.map((row) => row.id) } };
        const rows = await tx.orders.findMany({ where, select, orderBy: { id: 'asc' } });
        assert.equal(rows.length, locked.length, 'Selected order count changed');
        await write('before', backupRows(rows));
        for (const row of rows) {
          // Raw SQL avoids Prisma's @updatedAt side effect and leaves every other column intact.
          const changed = await tx.$executeRaw`
            UPDATE orders SET fulfillment_type = 'DELIVERY'::fulfillment_type
            WHERE id = ${row.id}::uuid AND seller_name_snapshot IS NOT NULL
              AND fulfillment_type = 'PICKUP_SCHOOL'::fulfillment_type
          `;
          assert.equal(changed, 1, 'Conditional order update changed no row');
        }
        const after = await tx.orders.findMany({ where, select, orderBy: { id: 'asc' } });
        assert(after.every((row) => row.fulfillment_type === 'DELIVERY'), 'Delivery correction incomplete');
        assert.deepEqual(withoutFulfillment(after), withoutFulfillment(rows), 'Other order fields changed');
        return rows;
      }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 60000 });
    } else {
      before = await prisma.orders.findMany({ where: candidateWhere, select, orderBy: { id: 'asc' } });
      await write('before', backupRows(before));
    }
    const result = {
      batch, mode: apply ? 'apply' : 'dry-run', matched: before.length, changed: apply ? before.length : 0,
      changes: backupRows(before).map((row) => ({ ...row, after_fulfillment_type: 'DELIVERY' })),
    };
    await write('result', result);
    (dependencies.log ?? console.log)(JSON.stringify(result, null, 2));
    return result;
  } finally {
    if (!dependencies.prisma) await prisma.$disconnect();
  }
}

module.exports = { main };
if (require.main === module) main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
