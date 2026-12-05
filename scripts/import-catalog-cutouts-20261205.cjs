// Dry-run: node --env-file=<main .env> scripts/import-catalog-cutouts-20261205.cjs <web-root> <report-dir> <40char-asset-commit>
// Append --apply to verify all published assets and write the catalog transaction.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const normalize = (value) => value.normalize('NFC').trim().toLocaleLowerCase('vi-VN');
const json = (value) => JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item, 2) + '\n';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash = /^[0-9a-f]{64}$/i;
const assetsFor = (item) => [item, ...(item.gallery_assets ?? []).map((asset) => ({ ...asset, sku: item.sku }))];

function validateManifest(manifest) {
  assert(typeof manifest.batch === 'string' && /^[a-z0-9-]{1,80}$/.test(manifest.batch), 'Invalid manifest batch');
  assert(Array.isArray(manifest.items) && manifest.items.length > 0, 'Empty manifest');
  for (const key of ['product_id', 'variant_id', 'sku', 'name', 'asset_path']) {
    assert.equal(new Set(manifest.items.map((item) => typeof item[key] === 'string' ? normalize(item[key]) : '')).size, manifest.items.length, `Duplicate manifest ${key}`);
  }
  for (const item of manifest.items) {
    assert(uuid.test(item.product_id) && uuid.test(item.variant_id), 'Invalid catalog identity');
    assert(typeof item.create === 'boolean' && typeof item.name === 'string' && item.name.trim() && item.name.length <= 160, 'Invalid product metadata');
    assert(item.rename === undefined || item.rename === false || (item.rename === true && !item.create && item.sku === 'XTN2027-BANH-TRANG'), 'Unauthorized product rename');
    assert(typeof item.sku === 'string' && item.sku.trim() && item.sku.length <= 60, 'Invalid SKU');
    assert(item.gallery_assets === undefined || Array.isArray(item.gallery_assets), 'Invalid product gallery');
    for (const asset of assetsFor(item)) {
      assert(typeof asset.source_file === 'string' && hash.test(asset.source_sha256) && hash.test(asset.image_sha256), 'Invalid image provenance');
      assert(Number.isSafeInteger(asset.image_bytes) && asset.image_bytes >= 16 && asset.image_bytes <= 10 * 1024 * 1024, 'Invalid image size');
      assert(typeof asset.asset_path === 'string' && asset.asset_path.startsWith('public/products/') && asset.asset_path.endsWith('.webp')
        && !asset.asset_path.includes('\\') && path.posix.normalize(asset.asset_path) === asset.asset_path && !asset.asset_path.split('/').includes('..'), 'Invalid asset path');
    }
    if (item.create) assert(Number.isSafeInteger(item.price_vnd) && item.price_vnd > 0 && item.price_vnd <= 2147483647
      && Number.isSafeInteger(item.initial_stock) && item.initial_stock >= 0 && item.initial_stock <= 2147483647, 'Invalid initial price or stock');
  }
}

function validateCurrent(manifest, products) {
  for (const item of manifest.items) {
    const product = products.find((row) => row.id === item.product_id);
    const variant = product?.variants.find((row) => row.id === item.variant_id);
    for (const row of products) {
      assert(normalize(row.name) !== normalize(item.name) || row.id === item.product_id, `Name collision: ${item.sku}`);
      for (const candidate of row.variants) {
        if (candidate.id === item.variant_id) assert(row.id === item.product_id && candidate.sku === item.sku
          && (!candidate.product_id || candidate.product_id === item.product_id), `Variant identity collision: ${item.sku}`);
        if (normalize(candidate.sku) === normalize(item.sku)) assert(row.id === item.product_id && candidate.id === item.variant_id
          && candidate.sku === item.sku, `SKU collision: ${item.sku}`);
      }
    }
    if (!item.create) assert(product && variant, `Missing existing product/variant: ${item.sku}`);
    else assert((!product && !variant) || (product && variant), `Incomplete catalog identity: ${item.sku}`);
  }
}

function assetUrl(item, commit) {
  assert(/^[0-9a-f]{40}$/i.test(commit), 'Provide an immutable 40-character asset commit');
  return `https://raw.githubusercontent.com/dhtphu05/order-it-youth-ADMIN/${commit.toLowerCase()}/${item.asset_path}`;
}
function buildPlan(manifest, products, commit) {
  validateManifest(manifest); validateCurrent(manifest, products);
  return manifest.items.map((item) => {
    const product = products.find((row) => row.id === item.product_id);
    const variant = product?.variants.find((row) => row.id === item.variant_id);
    const imageUrl = assetUrl(item, commit);
    const beforeImages = product?.image_urls ?? [];
    const afterImages = item.gallery_assets?.length ? assetsFor(item).map((asset) => assetUrl(asset, commit)) : beforeImages;
    const name = item.rename ? item.name : product?.name ?? item.name;
    return { product_id: item.product_id, variant_id: item.variant_id, sku: item.sku, name,
      action: !product ? 'create' : product.name !== name ? 'rename' : product.image_url !== imageUrl || JSON.stringify(beforeImages) !== JSON.stringify(afterImages) ? 'update-image' : 'unchanged',
      before_name: product?.name ?? null, after_name: name,
      before_image_url: product?.image_url ?? null, after_image_url: imageUrl,
      before_image_urls: beforeImages, after_image_urls: afterImages,
      price_vnd: variant?.price_vnd ?? item.price_vnd, stock: variant?.stock ?? item.initial_stock,
      initial_stock_added: product ? 0 : item.initial_stock };
  });
}
function verifyBytes(bytes, item) {
  assert.equal(bytes.length, item.image_bytes, `Image size mismatch: ${item.sku}`);
  assert.equal(sha(bytes), item.image_sha256.toLowerCase(), `Image checksum mismatch: ${item.sku}`);
  assert(bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    && bytes.readUInt32LE(4) + 8 === bytes.length && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16)), `Invalid WebP: ${item.sku}`);
}
async function verifyLocalAssets(manifest, webRoot) {
  const root = await fs.realpath(webRoot);
  for (const item of manifest.items.flatMap(assetsFor)) {
    const file = await fs.realpath(path.resolve(root, item.asset_path));
    assert(file.startsWith(root + path.sep), 'Asset escapes web root');
    verifyBytes(await fs.readFile(file), item);
  }
}
async function verifyRemoteAssets(manifest, commit, fetchImpl) {
  for (const item of manifest.items.flatMap(assetsFor)) {
    const response = await fetchImpl(assetUrl(item, commit), { signal: AbortSignal.timeout(30000), redirect: 'error' });
    assert(response.ok && response.headers.get('content-type')?.startsWith('image/'), `Published image unavailable: ${item.sku}`);
    verifyBytes(Buffer.from(await response.arrayBuffer()), item);
  }
}

async function applyCatalog(prisma, manifest, commit) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.products.findMany({ include: { variants: true }, orderBy: { id: 'asc' } });
    const plan = buildPlan(manifest, current, commit);
    for (const [index, item] of manifest.items.entries()) {
      const change = plan[index];
      if (change.action === 'unchanged') continue;
      if (change.action === 'create') {
        await tx.products.create({ data: { id: item.product_id, name: item.name, image_url: change.after_image_url, image_urls: change.after_image_urls } });
        await tx.product_variants.create({ data: { id: item.variant_id, product_id: item.product_id, sku: item.sku,
          price_vnd: item.price_vnd, stock: item.initial_stock } });
        if (item.initial_stock) await tx.stock_movements.create({ data: { variant_id: item.variant_id,
          kind: 'IMPORT', quantity: item.initial_stock, reason: manifest.batch } });
      } else {
        // Only the explicitly approved spicy-flavor rename may change an existing name.
        await tx.products.update({ where: { id: item.product_id }, data: {
          ...(change.before_image_url !== change.after_image_url ? { image_url: change.after_image_url } : {}),
          ...(JSON.stringify(change.before_image_urls) !== JSON.stringify(change.after_image_urls) ? { image_urls: change.after_image_urls } : {}),
          ...(change.action === 'rename' ? { name: change.after_name } : {}),
        } });
      }
      await tx.audit_logs.create({ data: { action: 'CATALOG_CUTOUT_IMPORT', entity: 'products', entity_id: item.product_id,
        details: { batch: manifest.batch, sku: item.sku, source_sha256: item.source_sha256, image_sha256: item.image_sha256,
          before_image_url: change.before_image_url, after_image_url: change.after_image_url,
          before_image_urls: change.before_image_urls, after_image_urls: change.after_image_urls,
          before_name: change.before_name, after_name: change.after_name, initial_stock_added: change.initial_stock_added } } });
    }
    return plan;
  }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 60000 });
}

function safeError(error, databaseUrl = process.env.DATABASE_URL) {
  let message = String(error.message ?? error);
  if (databaseUrl) message = message.split(databaseUrl).join('[redacted database URL]');
  return message.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, '[redacted database URL]');
}
async function main(args = process.argv.slice(2), dependencies = {}) {
  const [webRoot, reportDir, commit, flag] = args;
  assert(args.length >= 3 && args.length <= 4 && webRoot && reportDir && /^[0-9a-f]{40}$/i.test(commit)
    && (!flag || flag === '--apply'), 'Usage: node --env-file=<main .env> scripts/import-catalog-cutouts-20261205.cjs <web-root> <report-dir> <40char-asset-commit> [--apply]');
  const manifest = dependencies.manifest ?? require('./catalog-cutouts-20261205.json');
  validateManifest(manifest);
  await verifyLocalAssets(manifest, webRoot);
  const prisma = dependencies.prisma ?? new (require('@prisma/client').PrismaClient)();
  try {
    const before = await prisma.products.findMany({ include: { variants: true }, orderBy: { id: 'asc' } });
    const plan = buildPlan(manifest, before, commit);
    await fs.mkdir(reportDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const write = (name, value) => fs.writeFile(path.join(reportDir, `${name}-${stamp}.json`), json(value), { mode: 0o600 });
    await write('before', before);
    await write('plan', { batch: manifest.batch, asset_commit: commit.toLowerCase(), changes: plan });
    if (flag === '--apply') await verifyRemoteAssets(manifest, commit, dependencies.fetchImpl ?? fetch);
    const changes = flag === '--apply' ? await applyCatalog(prisma, manifest, commit) : plan;
    const result = { mode: flag === '--apply' ? 'apply' : 'dry-run', batch: manifest.batch, changes };
    await write('result', result);
    (dependencies.log ?? console.log)(json(result));
    return result;
  } finally { if (!dependencies.prisma) await prisma.$disconnect(); }
}
module.exports = { main, validateManifest, validateCurrent, buildPlan, verifyLocalAssets, verifyRemoteAssets, applyCatalog, safeError };
if (require.main === module) main().catch((error) => { console.error(safeError(error)); process.exitCode = 1; });
