// Usage: node --env-file=<.env> scripts/merge-dut-keychain-20261205.cjs <web-root> <report-dir> [--apply]
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PrismaClient } = require('@prisma/client');
const { validateManifest, verifyLocalAssets, verifyRemoteAssets, safeError } = require('./import-catalog-cutouts-20261205.cjs');
const manifest = require('./catalog-cutouts-20261205.json');
const commit = 'ae2ac95adcfd75bd6953b42953846bf07ed26a37';
const batch = 'dut-keychain-two-sides-20261205';
const keepId = 'a3981d0c-eeb3-5f85-8389-33abe6289ca3';
const duplicateId = '9c52c00e-041b-5f0a-96db-cefb035239c8';
const keepVariant = '6191fe23-a428-5236-86f1-e1f7e446557c';
const duplicateVariant = '06c4ff38-0888-5c49-a1cb-062d27711659';
const item = manifest.items.find((row) => row.product_id === keepId);
const images = [item, ...item.gallery_assets].map((asset) => `https://raw.githubusercontent.com/dhtphu05/order-it-youth-ADMIN/${commit}/${asset.asset_path}`);
const json = (value) => JSON.stringify(value, (_key, row) => typeof row === 'bigint' ? row.toString() : row, 2) + '\n';
const read = (tx) => tx.products.findMany({ where: { id: { in: [keepId, duplicateId] } }, include: { variants: true } });

async function merge(tx, apply) {
  const before = await read(tx);
  const keep = before.find((row) => row.id === keepId);
  const duplicate = before.find((row) => row.id === duplicateId);
  assert(keep && keep.variants.length === 1 && keep.variants[0].id === keepVariant
    && keep.variants[0].sku === 'XTN2027-MOC-KHOA-DUT' && keep.variants[0].price_vnd === 15000, 'Canonical DUT identity or price changed');
  const changed = Boolean(duplicate) || keep.name !== 'Móc khóa DUT' || JSON.stringify(keep.image_urls) !== JSON.stringify(images) || keep.image_url !== images[0];
  let removedImports = [];
  if (duplicate) {
    assert(duplicate.variants.length === 1 && duplicate.variants[0].id === duplicateVariant
      && duplicate.variants[0].sku === 'XTN2027-MOC-KHOA-BACH-KHOA'
      && duplicate.variants[0].stock === 1000, 'Duplicate identity or inventory changed');
    for (const model of ['order_items', 'cart_items', 'combo_components', 'warehouse_order_lines', 'warehouse_team_stock']) {
      assert.equal(await tx[model].count({ where: { variant_id: duplicateVariant } }), 0, `Duplicate is referenced by ${model}; refusing deletion`);
    }
    removedImports = await tx.stock_movements.findMany({ where: { variant_id: duplicateVariant } });
    assert(removedImports.length === 1 && removedImports[0].kind === 'IMPORT'
      && removedImports[0].quantity === 1000 && removedImports[0].reason === manifest.batch, 'Duplicate stock ledger changed');
  }
  if (apply && changed) {
    await tx.products.update({ where: { id: keepId }, data: {
      name: 'Móc khóa DUT', image_url: images[0], image_urls: images,
      description: keep.description || 'Hai mặt logo Bách khoa và DUT trên cùng một móc khóa.',
    } });
    if (duplicate) await tx.products.delete({ where: { id: duplicateId } });
    // Retain the erroneous duplicate import in the correction audit before its variant cascades away.
    await tx.audit_logs.create({ data: { action: 'CATALOG_DUPLICATE_MERGE', entity: 'products', entity_id: keepId,
      details: JSON.parse(json({ batch, before, removedImports, duplicateRemoved: Boolean(duplicate),
        canonicalVariantUnchanged: true, image_urls: images })) } });
  }
  return { batch, changed, before, after: apply ? await read(tx) : null,
    removedDuplicate: duplicate ? duplicateId : null, image_urls: images };
}

async function main() {
  const [webRoot, reportDir, flag] = process.argv.slice(2);
  assert(webRoot && reportDir && (!flag || flag === '--apply'), 'Provide web-root, report-dir and optional --apply');
  validateManifest(manifest);
  await verifyLocalAssets(manifest, webRoot);
  if (flag === '--apply') await verifyRemoteAssets(manifest, commit, fetch);
  const prisma = new PrismaClient();
  try {
    await fs.mkdir(reportDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.writeFile(path.join(reportDir, `dut-before-${stamp}.json`), json(await read(prisma)), { mode: 0o600 });
    const result = await prisma.$transaction((tx) => merge(tx, flag === '--apply'), { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 });
    await fs.writeFile(path.join(reportDir, `dut-result-${stamp}.json`), json(result), { mode: 0o600 });
    console.log(json({ mode: flag === '--apply' ? 'apply' : 'dry-run', changed: result.changed,
      removedDuplicate: result.removedDuplicate, imageCount: images.length,
      keptSku: 'XTN2027-MOC-KHOA-DUT', stock: result.before.find((row) => row.id === keepId).variants[0].stock }));
  } finally { await prisma.$disconnect(); }
}
if (require.main === module) main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
