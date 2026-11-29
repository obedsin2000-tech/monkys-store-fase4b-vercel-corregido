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
test('Catálogo: agrupa tallas por precio y color, redacta el pedido y marca fotos faltantes', () => {
  assert.deepEqual(catalog.modelDetails(model).lines, ['Beige / 30 · 32  S/ 119', 'Negro / 32 · 34  S/ 129']);
  const url = new URL(catalog.modelDetails(model).orderUrl);
  assert.equal(url.pathname, '/51989891140');
  assert.match(url.searchParams.get('text'), /color ___, talla ___/);
  assert.equal(catalog.catalogIssue({ ...model, photo: null }), 'Falta la foto');
  const single = {
    ...model,
    variants: [
      { color: 'Oliva', size: 'XL', price: 129 },
      { color: 'Oliva', size: 'M', price: 129 },
    ],
  };
  assert.deepEqual(catalog.modelDetails(single).lines, ['Oliva / M · XL']);
  assert.match(
    new URL(catalog.modelDetails(single).orderUrl).searchParams.get('text'),
    /en color oliva, talla ___/,
  );
});
test('PDF: A4 vertical, cuatro modelos distintos, enlaces por producto y continuación para muchos colores', async () => {
  const asset = (name) => fs.readFile(new URL('../public/catalogo/' + name, import.meta.url));
  const manyColors = {
    ...model,
    name: 'Casaca de prueba',
    category: 'Casacas',
    variants: Array.from({ length: 90 }, (_, i) => ({ color: 'Color ' + i, size: 'M', price: 100 })),
  };
  const models = [
    manyColors,
    ...Array.from({ length: 4 }, (_, i) => ({ ...model, id: 'id-' + i, name: 'Pantalón ' + i })),
  ];
  const bytes = await buildCustomerPdf(models, '28/11/2026', {
    asset,
    product: () => asset('cargo-beige.jpg'),
  });
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() >= 4);
  const links = [];
  for (const page of pdf.getPages()) {
    assert.ok(page.getHeight() > page.getWidth());
    const annots = page.node.Annots();
    for (const ref of annots?.asArray() ?? []) {
      const a = pdf.context.lookup(ref).lookup(PDFName.of('A'));
      if (a) links.push(a.lookup(PDFName.of('URI')).decodeText());
    }
  }
  assert.equal(links.length, 6);
  for (const m of models) assert.ok(links.includes(catalog.modelDetails(m).orderUrl));
});
