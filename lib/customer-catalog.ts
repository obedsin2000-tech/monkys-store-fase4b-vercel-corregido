export type CatalogModel = {
  id: string;
  name: string;
  description: string | null;
  category: string;
  photo: string | null;
  variants: { color: string; size: string; price: number | null; photo?: string }[];
};

export const catalogContact = 'https://wa.me/51989891140';
const alphabet = new Intl.Collator('es-PE', { numeric: true, sensitivity: 'base' });
const clothingSizes = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'XXXXL'];

export function catalogSection(category: string) {
  const label = category
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (/\bcasacas?\b/.test(label)) return 'Casacas tácticas';
  if (/\b(pantalon(es)?|cargos?|trekking)\b/.test(label)) return 'Pantalones de trekking';
  return category;
}

export function catalogPrice(price: number) {
  return 'S/ ' + price.toLocaleString('es-PE', { minimumFractionDigits: Number.isInteger(price) ? 0 : 2 });
}

export function colorKey(color: string) {
  return color.trim().normalize('NFC').toLocaleLowerCase('es-PE');
}

export function catalogColors(model: CatalogModel) {
  const groups = new Map<string, { color: string; variants: CatalogModel['variants'] }>();
  for (const variant of model.variants) {
    const key = colorKey(variant.color);
    const group = groups.get(key) ?? { color: variant.color.trim(), variants: [] };
    group.variants.push(variant);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => alphabet.compare(a.color, b.color));
}

function sizeRank(size: string) {
  const upper = size.toUpperCase();
  const extended = /^([2-4])XL$/.exec(upper);
  return clothingSizes.indexOf(extended ? 'X'.repeat(Number(extended[1])) + 'L' : upper);
}

export function colorDetails(model: CatalogModel, group: ReturnType<typeof catalogColors>[number]) {
  const prices = new Map<number, Set<string>>();
  for (const { price, size } of group.variants) {
    if (price === null) continue;
    const sizes = prices.get(price) ?? new Set<string>();
    sizes.add(size);
    prices.set(price, sizes);
  }
  const commonPrice = prices.size === 1 ? [...prices.keys()][0] : null;
  const lines = [...prices].sort(([a], [b]) => a - b).map(([price, sizes]) => {
    const sorted = [...sizes].sort((a, b) => {
      const ai = sizeRank(a), bi = sizeRank(b);
      if (ai >= 0 && bi >= 0) return ai - bi;
      if (ai >= 0 || bi >= 0) return ai >= 0 ? -1 : 1;
      return alphabet.compare(a, b);
    });
    return group.color + ' / ' + sorted.join(' · ') + (commonPrice === null ? '  ' + catalogPrice(price) : '');
  });
  const article = /^casaca\b/i.test(model.name)
    ? 'la '
    : /^pantal[oó]n\b/i.test(model.name)
      ? 'el '
      : 'el modelo ';
  const message =
    'Hola, quisiera pedir ' +
    article +
    model.name +
    ' en color ' +
    colorKey(group.color) +
    ', talla ___. ¿Cómo puedo completar mi compra?';
  return { lines, commonPrice, orderUrl: catalogContact + '?text=' + encodeURIComponent(message) };
}

export function catalogIssue(model: CatalogModel) {
  if (!model.photo && !model.variants.some((v) => v.photo)) return 'Falta la foto';
  if (model.variants.some((v) => v.price == null || !Number.isFinite(v.price))) return 'Falta el precio';
  return '';
}
