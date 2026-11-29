export type CatalogModel = {
  id: string;
  name: string;
  description: string | null;
  category: string;
  photo: string | null;
  variants: { color: string; size: string; price: number | null }[];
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

export function modelDetails(model: CatalogModel) {
  const colors = new Map<string, Map<number, Set<string>>>();
  for (const variant of model.variants) {
    if (variant.price === null) continue;
    const prices = colors.get(variant.color) ?? new Map<number, Set<string>>();
    const sizes = prices.get(variant.price) ?? new Set<string>();
    sizes.add(variant.size);
    prices.set(variant.price, sizes);
    colors.set(variant.color, prices);
  }
  const prices = new Set(model.variants.map((v) => v.price));
  const commonPrice = prices.size === 1 ? model.variants[0]?.price : null;
  const lines: string[] = [];
  for (const color of [...colors.keys()].sort(alphabet.compare)) {
    for (const [price, sizes] of [...colors.get(color)!].sort(([a], [b]) => a - b)) {
      const sorted = [...sizes].sort((a, b) => {
        const ai = clothingSizes.indexOf(a.toUpperCase()),
          bi = clothingSizes.indexOf(b.toUpperCase());
        return ai >= 0 && bi >= 0 ? ai - bi : alphabet.compare(a, b);
      });
      lines.push(
        color + ' / ' + sorted.join(' · ') + (commonPrice == null ? '  ' + catalogPrice(price) : ''),
      );
    }
  }
  const color = colors.size === 1 ? [...colors.keys()][0].toLocaleLowerCase('es-PE') : '___';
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
    color +
    ', talla ___. ¿Cómo puedo completar mi compra?';
  return { lines, commonPrice, orderUrl: catalogContact + '?text=' + encodeURIComponent(message) };
}

export function catalogIssue(model: CatalogModel) {
  if (!model.photo) return 'Falta la foto';
  if (model.variants.some((v) => v.price == null || !Number.isFinite(v.price))) return 'Falta el precio';
  return '';
}
