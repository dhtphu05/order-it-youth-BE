// Usage: node --env-file=.env scripts/set-gift-stock-zero-20261205.cjs <report-dir> [--apply]
// Without --apply this only saves the current quantities and proposed changes.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PrismaClient } = require('@prisma/client');
const { safeError } = require('./import-catalog-cutouts-20261205.cjs');

const batch = 'stock-zero-bao-li-xi-lich-20261205';
const targets = [
  { id: '3a097e82-8050-56f5-b9e6-d30655c02ff6', sku: 'XTN2027-BAO-LI-XI' },
  { id: '3ae15521-8797-551f-ab07-008384c83323', sku: 'XTN2027-LICH' },
];
const json = (value) => JSON.stringify(value, (_key, row) => typeof row === 'bigint' ? row.toString() : row, 2) + '\n';

async function main() {
  const args = process.argv.slice(2);
  const [reportDir, flag] = args;
  assert(reportDir && args.length <= 2 && (!flag || flag === '--apply'), 'Provide report-dir and optional --apply');
  await fs.mkdir(reportDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const prisma = new PrismaClient();
  try {
    const changes = await prisma.$transaction(async (tx) => {
      const before = await tx.product_variants.findMany({
        where: { id: { in: targets.map((target) => target.id) } },
        include: { product: { select: { name: true } } },
      });
      assert.equal(before.length, targets.length, 'Missing target variants');
      for (const target of targets) {
        const row = before.find((variant) => variant.id === target.id);
        assert(row?.sku === target.sku, 'Target SKU changed');
        assert(Number.isSafeInteger(row.stock) && row.stock >= 0, 'Invalid current quantity');
      }
      await fs.writeFile(path.join(reportDir, `stock-before-${stamp}.json`), json(before), { mode: 0o600 });
      for (const row of before) {
        if (flag !== '--apply' || row.stock === 0) continue;
        await tx.product_variants.update({ where: { id: row.id }, data: { stock: 0 } });
        await tx.stock_movements.create({ data: {
          variant_id: row.id, kind: 'ADJUST', quantity: -row.stock, reason: batch,
        } });
        await tx.audit_logs.create({ data: {
          action: 'INVENTORY_SET_ZERO', entity: 'product_variants', entity_id: row.id,
          details: { batch, sku: row.sku, name: row.product.name, before_stock: row.stock, after_stock: 0, delta: -row.stock },
        } });
      }
      return before.map((row) => ({ name: row.product.name, sku: row.sku,
        before_stock: row.stock, after_stock: 0, changed: flag === '--apply' && row.stock !== 0 }));
    }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 });
    const result = { batch, mode: flag === '--apply' ? 'apply' : 'dry-run', changes };
    await fs.writeFile(path.join(reportDir, `stock-result-${stamp}.json`), json(result), { mode: 0o600 });
    console.log(json(result));
  } finally { await prisma.$disconnect(); }
}

if (require.main === module) main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
