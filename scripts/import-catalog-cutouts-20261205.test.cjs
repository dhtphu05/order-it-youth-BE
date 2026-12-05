const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { main, applyCatalog, buildPlan, validateManifest, safeError } = require('./import-catalog-cutouts-20261205.cjs');
const source = require('./catalog-cutouts-20261205.json');
const COMMIT = 'a'.repeat(40);
const webp = Buffer.alloc(24);
webp.write('RIFF'); webp.writeUInt32LE(16, 4); webp.write('WEBP', 8); webp.write('VP8 ', 12); webp.writeUInt32LE(4, 16);
const mockAsset = (item) => ({ ...item, image_bytes: webp.length, image_sha256: createHash('sha256').update(webp).digest('hex') });
const allAssets = (data) => data.items.flatMap((item) => [item, ...(item.gallery_assets ?? [])]);
const manifest = () => ({ ...source, items: source.items.map((item) => ({ ...mockAsset(item), ...(item.gallery_assets ? { gallery_assets: item.gallery_assets.map(mockAsset) } : {}) })) });
const initial = (data) => data.items.filter((item) => !item.create).map((item, index) => ({
  id: item.product_id, name: item.rename ? 'Bánh tráng' : `Operator renamed ${index}`, image_url: `https://old.test/${index}.webp`, image_urls: [],
  description: 'Keep description', is_donation_item: true, variants: [{ id: item.variant_id, product_id: item.product_id,
    sku: item.sku, price_vnd: 25000 + index, price_version: 998n, stock: 949 + index, option1: 'Keep option' }],
}));
function database(products) {
  let rows = structuredClone(products);
  let audits = [], movements = [];
  const events = [];
  const prisma = {
    products: {
      findMany: async () => { events.push('read'); return structuredClone(rows); },
      create: async ({ data }) => { events.push('product:create'); rows = [...rows, { ...data, variants: [] }]; return data; },
      update: async ({ where, data }) => { events.push('product:update'); assert.ok(Object.keys(data).every((key) => ['image_url', 'image_urls', 'name'].includes(key))); rows = rows.map((row) => row.id === where.id ? { ...row, ...data } : row); return rows.find((row) => row.id === where.id); },
    },
    product_variants: { create: async ({ data }) => { events.push('variant:create'); const variant = { ...data, price_version: 42n }; rows = rows.map((row) => row.id === data.product_id ? { ...row, variants: [...row.variants, variant] } : row); return variant; } },
    stock_movements: { create: async ({ data }) => { events.push('stock:create'); movements = [...movements, data]; } },
    audit_logs: { create: async ({ data }) => { events.push('audit:create'); audits = [...audits, data]; } },
    $transaction: async (work, options) => {
      events.push('transaction'); assert.equal(options.isolationLevel, 'Serializable');
      const before = structuredClone({ rows, audits, movements });
      try { return await work(prisma); } catch (error) { rows = before.rows; audits = before.audits; movements = before.movements; throw error; }
    },
  };
  return { prisma, events, rows: () => rows, audits: () => audits, movements: () => movements };
}
async function files(t, data) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'catalog-cutouts-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const item of allAssets(data)) { const file = path.join(root, item.asset_path); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, webp); }
  return { root, reports: path.join(root, 'reports') };
}
const remote = async () => ({ ok: true, headers: new Headers({ 'content-type': 'image/webp' }), arrayBuffer: async () => webp });

test('dry-run records a private snapshot/plan without remote calls or any DB writes', async (t) => {
  const data = manifest(), dirs = await files(t, data), db = database(initial(data));
  const result = await main([dirs.root, dirs.reports, COMMIT], { manifest: data, prisma: db.prisma, fetchImpl: async () => { throw new Error('Unexpected network'); }, log: () => {} });
  assert.equal(result.mode, 'dry-run');
  assert.equal(result.changes.filter((row) => row.action === 'create').length, 2);
  assert.deepEqual(db.events, ['read']);
  const names = await fs.readdir(dirs.reports);
  assert.ok(names.some((name) => name.startsWith('before-')));
  assert.ok(names.some((name) => name.startsWith('plan-')));
  for (const name of names) assert.equal((await fs.stat(path.join(dirs.reports, name))).mode & 0o777, 0o600);
});

test('first apply verifies all eight immutable remote images before writes; inventory and other operator names stay intact', async (t) => {
  const data = manifest(), dirs = await files(t, data), before = initial(data), db = database(before);
  let checked = 0;
  const fetchImpl = async (url, options) => {
    assert.ok(url.startsWith(`https://raw.githubusercontent.com/dhtphu05/order-it-youth-ADMIN/${COMMIT}/public/products/`));
    assert.equal(db.events.includes('transaction'), false);
    assert.ok(options.signal); checked++; return remote();
  };
  const result = await main([dirs.root, dirs.reports, COMMIT, '--apply'], { manifest: data, prisma: db.prisma, fetchImpl, log: () => {} });
  assert.equal(result.mode, 'apply'); assert.equal(checked, 8);
  assert.equal(db.rows().length, 7); assert.equal(db.movements().length, 2); assert.equal(db.audits().length, 7);
  for (const original of before) {
    const current = db.rows().find((row) => row.id === original.id);
    const item = data.items.find((entry) => entry.product_id === original.id);
    assert.deepEqual({ ...current, image_url: original.image_url, ...(item.rename ? { name: original.name } : {}) }, original);
  }
  for (const item of data.items.filter((item) => item.create)) {
    const current = db.rows().find((row) => row.id === item.product_id);
    assert.equal(current.variants[0].price_vnd, 15000); assert.equal(current.variants[0].stock, 1000);
    assert.ok(db.movements().some((row) => row.variant_id === item.variant_id && row.kind === 'IMPORT' && row.quantity === 1000));
  }
  assert.ok(db.audits().every((row) => row.details.after_image_url.includes(COMMIT)));
});

test('explicit spicy-flavor rename preserves the original IDs, SKU, price, price_version and stock', async () => {
  const data = manifest(), before = initial(data), item = data.items.find((row) => row.rename), db = database(before);
  const original = before.find((row) => row.id === item.product_id);
  const plan = await applyCatalog(db.prisma, data, COMMIT);
  const current = db.rows().find((row) => row.id === item.product_id);
  assert.equal(current.name, 'Bánh tráng Xì Lay vị cay');
  assert.deepEqual(current.variants, original.variants);
  assert.equal(current.variants[0].sku, 'XTN2027-BANH-TRANG');
  assert.equal(plan.find((row) => row.product_id === item.product_id).action, 'rename');
  const audit = db.audits().find((row) => row.entity_id === item.product_id);
  assert.equal(audit.details.before_name, 'Bánh tráng');
  assert.equal(audit.details.after_name, item.name);
  assert.equal(audit.details.initial_stock_added, 0);
  assert.equal(db.movements().some((row) => row.variant_id === item.variant_id), false);
  const unauthorized = { ...data, items: data.items.map((row) => row.sku === 'XTN2027-MOC-KHOA' ? { ...row, rename: true } : row) };
  assert.throws(() => validateManifest(unauthorized), /rename/i);
});

test('rerun changes no existing row, inventory, version or audit; a later asset commit only updates images', async () => {
  const data = manifest(), db = database(initial(data));
  await applyCatalog(db.prisma, data, COMMIT);
  const before = structuredClone(db.rows());
  const audits = db.audits().length, movements = db.movements().length;
  const again = await applyCatalog(db.prisma, data, COMMIT);
  assert.ok(again.every((row) => row.action === 'unchanged'));
  assert.deepEqual(db.rows(), before); assert.equal(db.audits().length, audits); assert.equal(db.movements().length, movements);
  await applyCatalog(db.prisma, data, 'b'.repeat(40));
  for (const row of db.rows()) assert.deepEqual(row.variants, before.find((previous) => previous.id === row.id).variants);
  assert.equal(db.movements().length, movements);
  assert.ok(db.audits().slice(audits).every((row) => row.details.initial_stock_added === 0 && row.details.before_image_url.includes(COMMIT)));
});

test('rejects name/SKU/ID collisions and missing existing variants before mutating anything', async () => {
  const data = manifest(), base = initial(data), target = data.items.find((item) => item.create);
  const cases = [
    [...base, { id: 'other-id', name: target.name.toUpperCase(), variants: [] }],
    [...base, { id: 'other-id', name: 'Other', variants: [{ id: 'other-variant', sku: target.sku }] }],
    [...base, { id: 'other-id', name: 'Other', variants: [{ id: target.variant_id, sku: 'OTHER' }] }],
    base.map((row, index) => index === 0 ? { ...row, variants: [] } : row),
    [...base, { id: target.product_id, name: target.name, variants: [] }],
    base.map((row, index) => index === 0 ? { ...row, variants: [{ ...row.variants[0], sku: 'WRONG' }] } : row),
  ];
  for (const products of cases) {
    const db = database(products);
    await assert.rejects(applyCatalog(db.prisma, data, COMMIT));
    assert.equal(db.events.some((event) => event.endsWith(':create') || event.endsWith(':update')), false);
  }
});

test('a failed remote image SHA aborts before transaction and cannot write any catalog data', async (t) => {
  const data = manifest(), dirs = await files(t, data), db = database(initial(data));
  let checked = 0;
  const changed = Buffer.from(webp); changed[20] ^= 1;
  await assert.rejects(main([dirs.root, dirs.reports, COMMIT, '--apply'], { manifest: data, prisma: db.prisma,
    fetchImpl: async () => ({ ...await remote(), arrayBuffer: async () => ++checked === allAssets(data).length ? changed : webp }), log: () => {} }), /checksum/i);
  assert.equal(checked, 8);
  assert.deepEqual(db.events, ['read']);
});

test('validates local bytes, bounded paths, immutable commit and duplicate manifest identities', async (t) => {
  const data = manifest(), dirs = await files(t, data), db = database(initial(data));
  await fs.writeFile(path.join(dirs.root, data.items[0].asset_path), Buffer.from('not WebP'));
  await assert.rejects(main([dirs.root, dirs.reports, COMMIT], { manifest: data, prisma: db.prisma, log: () => {} }));
  assert.deepEqual(db.events, []);
  assert.throws(() => buildPlan(data, initial(data), 'main'));
  assert.throws(() => validateManifest({ ...data, items: [...data.items, data.items[0]] }));
  assert.throws(() => validateManifest({ ...data, items: [{ ...data.items[0], asset_path: '../secret.webp' }] }));
  assert.throws(() => validateManifest({ ...data, items: [{ ...data.items[0], price_vnd: -1, create: true }] }));
  assert.ok(!safeError(new Error('postgresql://name:secret@host/private')).includes('secret'));
});
