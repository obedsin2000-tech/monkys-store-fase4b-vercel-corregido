import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { database, session, operatorId, inactiveId } from './helpers/database.mjs';
import { load } from './helpers/components.mjs';

const catalog = load('lib/customer-catalog.ts');
const { buildCustomerPdf } = load('lib/customer-catalog-pdf.ts', { './customer-catalog': catalog });
const model = {
  id: crypto.randomUUID(),
  name: 'Pantalón Ladera',
  category: 'Pantalones trekking',
  description: 'Corte recto.',
  photo: crypto.randomUUID(),
  variants: [
    { color: 'Beige', size: '30', price: 119 },
    { color: 'Beige', size: '32', price: 119 },
    { color: 'Negro', size: '32', price: 129 },
    { color: 'Negro', size: '34', price: 129 },
  ],
};
test('Catálogo: stock por combinación, seguridad de lectura y salida sin campos internos', async (t) => {
  const db = await database();
  t.after(() => db.close());
  const key = {
    product_code: crypto.randomUUID(),
    name: 'Pantalón Ladera',
    category: 'Pantalones trekking',
    cost: 13,
    min_stock: 1,
    initial_stock: 1,
  };
  await db.query('select public.import_catalog($1::jsonb)', [
    JSON.stringify(
      model.variants.map((v) => ({
        ...key,
        sku: crypto.randomUUID(),
        color: v.color,
        size: v.size,
        sale_price: v.price,
      })),
    ),
  ]);
  const snapshot = async () =>
    (await db.query('select public.customer_catalog_snapshot() as models')).rows[0].models;
  const [before] = await snapshot();
  assert.equal(before.variants.length, 4);
  await db.exec(
    "RESET ROLE; UPDATE public.variants SET reserved=1 WHERE color='Beige' AND size='32'; UPDATE public.variants SET blocked=1 WHERE color='Negro' AND size='34';",
  );
  await session(db, operatorId);
  const [after] = await snapshot();
  assert.deepEqual(
    after.variants.map((v) => [v.color, v.size]),
    [
      ['Beige', '30'],
      ['Negro', '32'],
    ],
  );
  assert.deepEqual(Object.keys(after).sort(), ['category','description','id','name','photo','variants']);
  for (const variant of after.variants) assert.deepEqual(Object.keys(variant).sort(), ['color','price','size']);
  await db.exec('RESET ROLE; UPDATE public.products SET active=false');
  await session(db, operatorId);
  assert.deepEqual(await snapshot(), []);
  await session(db, inactiveId);
  assert.deepEqual(await snapshot(), []);
  await session(db, null, 'anon');
  await assert.rejects(snapshot(), /permission denied/i);
});
test('Catálogo: una ficha por color, con sus tallas, precios y enlace de pedido', () => {
  const mixed = { ...model, variants: [...model.variants,
    { color: ' NEGRO ', size: '36', price: 139 },
    { color: 'Negro', size: '34', price: 129 },
  ] };
  const groups = catalog.catalogColors(mixed);
  assert.deepEqual(groups.map((g) => g.color), ['Beige', 'Negro']);
  const [beige, negro] = groups.map((g) => catalog.colorDetails(mixed, g));
  assert.deepEqual(beige.lines, ['Beige / 30 · 32']);
  assert.equal(beige.commonPrice, 119);
  assert.deepEqual(negro.lines, ['Negro / 32 · 34  S/ 129', 'Negro / 36  S/ 139']);
  assert.equal(negro.commonPrice, null);
  for (const [card, color] of [[beige, 'beige'], [negro, 'negro']]) {
    const url = new URL(card.orderUrl);
    assert.equal(url.pathname, '/51989891140');
    assert.ok(url.searchParams.get('text').includes('Pantalón Ladera en color ' + color + ', talla ___'));
  }
  assert.equal(catalog.catalogIssue({ ...model, photo: null }), 'Falta la foto');
});
test('PDF: casacas y pantalones en fichas horizontales por color, también al paginar', async () => {
  const asset = (name) => fs.readFile(new URL('../public/catalogo/' + name, import.meta.url));
  const jacket = { ...model, name: 'Casaca de prueba', category: 'Casacas',
    variants: Array.from({ length: 12 }, (_, i) => ({ color: 'Color ' + i, size: 'M', price: 100 })),
  };
  const models = [
    jacket,
    ...Array.from({ length: 4 }, (_, i) => ({ ...model, id: 'id-' + i, name: 'Pantalón ' + i })),
  ];
  const savedPhoto = crypto.randomUUID();
  models[2].variants = model.variants.map((v) => v.color === 'Negro' ? { ...v, photo: savedPhoto } : v);
  const fetched = [];
  const exact = [];
  const bytes = await buildCustomerPdf(models, '28/11/2026', {
    asset,
    product: (m, photo) => { fetched.push([m.id, photo]); return asset('cargo-beige.jpg'); },
    colorProduct: (m, color) => {
      if (m.id !== 'id-0' || color !== 'Negro') return;
      exact.push([m.id, color]);
      return asset('casaca-negra.jpg');
    },
  });
  assert.deepEqual(fetched.sort(), [...models.map((m) => [m.id, m.photo]), [models[2].id, savedPhoto]].sort());
  assert.deepEqual(exact, [['id-0', 'Negro']]);
  const pdf = await PDFDocument.load(bytes);
  const links = [];
  for (const page of pdf.getPages()) {
    assert.ok(page.getHeight() > page.getWidth());
    const rows = new Map();
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const annot = pdf.context.lookup(ref);
      const action = annot.lookup(PDFName.of('A'));
      if (!action) continue;
      const uri = action.lookup(PDFName.of('URI')).decodeText();
      if (uri === catalog.catalogContact) continue;
      links.push(uri);
      const [x, y] = annot.lookup(PDFName.of('Rect')).asArray().map((n) => n.asNumber());
      const xs = rows.get(y) ?? [];
      xs.push(x);
      rows.set(y, xs);
    }
    for (const xs of rows.values()) {
      assert.ok(xs.length <= 3);
      assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
    }
    if (page === pdf.getPages()[1]) assert.equal([...rows.values()][0].length, 3);
  }
  assert.equal(links.length, 20);
  assert.deepEqual(links, models.flatMap((m) => catalog.catalogColors(m).map((g) => catalog.colorDetails(m, g).orderUrl)));
});

test('Catálogo: la descripción se guarda una vez por modelo y se puede retirar', async (t) => {
  const db = await database();
  t.after(() => db.close());
  const code = crypto.randomUUID();
  await db.query('SELECT public.import_catalog($1::jsonb)', [JSON.stringify(
    ['Negro', 'Oliva'].map(color => ({ product_code: code, name: 'Pantalón', sku: crypto.randomUUID(),
      size: 'M', color, sale_price: 100, initial_stock: 2, cost: 30, min_stock: 1 })),
  )]);
  const id = (await db.query('SELECT id FROM public.products')).rows[0].id;
  const save = async (old, value) => (await db.query('SELECT public.set_catalog_description($1,$2,$3) AS ok', [id, old, value])).rows[0].ok;
  const snapshot = async () => (await db.query('SELECT public.customer_catalog_snapshot() AS models')).rows[0].models[0];
  assert.equal(await save(null, 'Bolsillos cargo con tapa.'), true);
  const item = await snapshot();
  assert.equal(item.description, 'Bolsillos cargo con tapa.');
  assert.equal(item.variants.length, 2);
  assert.equal(await save(null, 'Otro texto'), false);
  assert.equal(await save(item.description, ''), true);
  assert.equal((await snapshot()).description, null);
  await session(db, operatorId);
  await assert.rejects(save(null, 'Cambio'), /administrador/);
});
