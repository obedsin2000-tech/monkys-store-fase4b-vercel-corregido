const collator = new Intl.Collator('es-PE', { numeric: true, sensitivity: 'base' });
const clothingSizes = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', '4XL', '5XL', '6XL'];
const sizeOrder = new Map(clothingSizes.map((size, index) => [size, index]));

export function compareSizes(a: string, b: string) {
  const rank = (size: string) => sizeOrder.get(size.trim().toUpperCase()) ?? clothingSizes.length;
  return rank(a) - rank(b) || collator.compare(a, b);
}
