'use client';

import { useId, useState } from 'react';
import { compareSizes } from '@/lib/clothing-sizes';
import type { InventoryChoice, ReportOptions } from '@/lib/reporting';

const alphabet = new Intl.Collator('es-PE', { numeric: true, sensitivity: 'base' });

export function ReportInventoryFields({ choices, options }: { choices: InventoryChoice[]; options: ReportOptions }) {
  const namesId = useId();
  const [category, setCategory] = useState(options.category || '');
  const [size, setSize] = useState(options.garment_size || '');
  const [color, setColor] = useState(options.color || '');
  const categories = new Map(choices.map(row => [row.category_id, row.category]));
  const rows = choices.filter(row => !category || row.category_id === category);
  const sizes = new Set(rows.filter(row => !color || row.color === color).map(row => row.size));
  const colors = new Set(rows.filter(row => !size || row.size === size).map(row => row.color));
  const names = new Set(rows.filter(row => (!size || row.size === size) && (!color || row.color === color)).map(row => row.product));
  if (size) sizes.add(size);
  if (color) colors.add(color);
  if (category && !categories.has(category)) categories.set(category, 'Categoría seleccionada');

  function changeCategory(value: string) {
    const next = choices.filter(row => !value || row.category_id === value);
    const nextSize = next.some(row => row.size === size) ? size : '';
    setSize(nextSize);
    setColor(next.some(row => (!nextSize || row.size === nextSize) && row.color === color) ? color : '');
    setCategory(value);
  }

  return <>
    <label>Categoría
      <select name="categoria" value={category} onChange={e => changeCategory(e.target.value)}>
        <option value="">Todas las categorías</option>
        {[...categories].sort((a, b) => alphabet.compare(a[1], b[1])).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    <label>Nombre o SKU
      <input type="search" name="q" list={namesId} maxLength={80} defaultValue={options.q} placeholder="Escribe parte del nombre o SKU" />
      <datalist id={namesId}>{[...names].sort(alphabet.compare).map(name => <option key={name} value={name} />)}</datalist>
    </label>
    <label>Talla
      <select name="talla" value={size} onChange={e => setSize(e.target.value)}>
        <option value="">Todas las tallas</option>
        {[...sizes].filter(Boolean).sort(compareSizes).map(value => <option key={value}>{value}</option>)}
      </select>
    </label>
    <label>Color
      <select name="color" value={color} onChange={e => setColor(e.target.value)}>
        <option value="">Todos los colores</option>
        {[...colors].filter(Boolean).sort(alphabet.compare).map(value => <option key={value}>{value}</option>)}
      </select>
    </label>
  </>;
}
