// Usage: node --env-file=.env scripts/import-catalog-20261204.cjs <photos-dir> <report-dir> [--apply]
// Re-running updates names/prices/photos while preserving stock already in use.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const catalog = require('./catalog-20261204.json');

const prisma = new PrismaClient();
const batch = 'catalog-20261204';
const json = (value) => JSON.stringify(value, (_key, v) => typeof v === 'bigint' ? v.toString() : v, 2) + '\n';
const digest = (buffer) => createHash('sha256').update(buffer).digest('hex');
const write = (file, value) => fs.writeFile(file, json(value), { mode: 0o600 });
const normalize = (value) => value.normalize('NFC').toLocaleLowerCase('vi-VN');

function validateCurrent(products) {
  for (const item of catalog.items) {
    assert(Number.isSafeInteger(item.price_vnd) && item.price_vnd > 0);
    assert(Number.isSafeInteger(item.initial_stock) && item.initial_stock >= 0);
    for (const product of products) {
      const matching = normalize(product.name) === normalize(item.name)
        || product.variants.some((variant) => variant.sku === item.sku);
      assert(!matching || product.id === item.product_id, `Catalog collision: ${item.sku}`);
      if (product.id === item.product_id) {
        for (const variant of product.variants) {
          assert(variant.sku !== item.sku || variant.id === item.variant_id, `Variant collision: ${item.sku}`);
          assert(variant.id !== item.variant_id || variant.sku === item.sku, `SKU mismatch: ${item.sku}`);
        }
      }
    }
  }
}

async function main() {
  const [photosDir, reportDir, flag] = process.argv.slice(2);
  assert(photosDir && reportDir && (!flag || flag === '--apply'), 'Provide photos-dir, report-dir and optional --apply');
  const files = await fs.readdir(photosDir);
  async function sourceFile(name) {
    assert(path.basename(name) === name);
    const matches = files.filter((file) => normalize(file) === normalize(name));
    assert(matches.length === 1, `Expected exactly one source file: ${name}`);
    const file = path.join(photosDir, matches[0]);
    const buffer = await fs.readFile(file);
    assert(buffer.length > 0 && buffer.length <= 10 * 1024 * 1024, `Invalid image size: ${name}`);
    assert(buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      || buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), `Expected JPEG/PNG: ${name}`);
    return { file, sha256: digest(buffer) };
  }
  const source = await sourceFile(catalog.source);
  const photos = {};
  for (const item of catalog.items) {
    if (item.image_file) photos[item.sku] = await sourceFile(item.image_file);
  }
  const before = await prisma.products.findMany({ include: { variants: true }, orderBy: { name: 'asc' } });
  validateCurrent(before);
  await fs.mkdir(reportDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await write(path.join(reportDir, `before-${stamp}.json`), before);
  await write(path.join(reportDir, 'plan.json'), { batch, source_sha256: source.sha256, items: catalog.items });
  if (flag !== '--apply') {
    console.log(json({ mode: 'dry-run', database_host: new URL(process.env.DATABASE_URL).hostname,
      existing_products: before.length, products: catalog.items.length, images: Object.keys(photos).length,
      items: catalog.items.map(({ name, price_vnd, initial_stock, image_file }) => ({ name, price_vnd, initial_stock, image_file })) }));
    return;
  }
  // Photos are immutable web assets; verify the published bytes before writing any URL to DB.
  const attached = {};
  for (const item of catalog.items) {
    const photo = photos[item.sku];
    if (!photo) continue;
    assert(item.image_url?.startsWith('https://raw.githubusercontent.com/dhtphu05/order-it-youth-ADMIN/'), `Invalid asset URL: ${item.sku}`);
    const response = await fetch(item.image_url, { signal: AbortSignal.timeout(30000) });
    assert(response.ok && response.headers.get('content-type')?.startsWith('image/'), `Image unavailable: ${item.sku}`);
    assert(digest(Buffer.from(await response.arrayBuffer())) === photo.sha256, `Image checksum mismatch: ${item.sku}`);
    attached[item.sku] = { url: item.image_url, sha256: photo.sha256, source: item.image_file };
    await write(path.join(reportDir, 'images.json'), attached);
    console.log(`Verified image: ${item.name}`);
  }
  const changes = await prisma.$transaction(async (tx) => {
    const current = await tx.products.findMany({ include: { variants: true } });
    validateCurrent(current);
    const applied = [];
    for (const item of catalog.items) {
      const product = current.find((row) => row.id === item.product_id);
      const variant = product?.variants.find((row) => row.id === item.variant_id);
      const image = attached[item.sku]?.url;
      const productData = {
        ...(product?.name !== item.name ? { name: item.name } : {}),
        ...(image && product?.image_url !== image ? { image_url: image } : {}),
      };
      if (!product) await tx.products.create({ data: { id: item.product_id, name: item.name, image_url: image ?? null } });
      else if (Object.keys(productData).length) await tx.products.update({ where: { id: product.id }, data: productData });
      const priceChanged = variant?.price_vnd !== item.price_vnd;
      if (!variant) {
        await tx.product_variants.create({ data: { id: item.variant_id, product_id: item.product_id,
          sku: item.sku, price_vnd: item.price_vnd, price_version: BigInt(Date.now()), stock: item.initial_stock } });
        if (item.initial_stock) await tx.stock_movements.create({ data: { variant_id: item.variant_id,
          kind: 'IMPORT', quantity: item.initial_stock, reason: batch } });
      } else if (priceChanged) {
        const now = BigInt(Date.now());
        await tx.product_variants.update({ where: { id: variant.id }, data: { price_vnd: item.price_vnd,
          price_version: now > variant.price_version ? now : variant.price_version + 1n } });
      }
      const changed = !product || !variant || priceChanged || Object.keys(productData).length > 0;
      if (changed) await tx.audit_logs.create({ data: { action: 'CATALOG_IMPORT', entity: 'products',
        entity_id: item.product_id, details: { batch, source_sha256: source.sha256, sku: item.sku,
          price_vnd: item.price_vnd, previous_price_vnd: variant?.price_vnd ?? null,
          initial_stock_added: variant ? 0 : item.initial_stock } } });
      applied.push({ name: item.name, price_vnd: item.price_vnd, stock: variant?.stock ?? item.initial_stock,
        image_url: image ?? product?.image_url ?? null, changed });
    }
    return applied;
  }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 60000 });
  await write(path.join(reportDir, `result-${stamp}.json`), changes);
  console.log(json({ batch, applied: changes }));
}

main().catch((error) => {
  let message = String(error.message ?? error);
  for (const key of ['DATABASE_URL']) {
    if (process.env[key]) message = message.split(process.env[key]).join('[redacted]');
  }
  console.error(message);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
