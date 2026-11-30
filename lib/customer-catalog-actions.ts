'use server';

import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import type { CatalogModel } from '@/lib/customer-catalog';

export async function readCustomerCatalog() {
  const { supabase, role } = await requireUser();
  const { data, error } = await supabase.rpc('customer_catalog_snapshot');
  if (error || !Array.isArray(data)) {
    const message =
      error?.code === 'PGRST202'
        ? 'Aplica la migración 016_catalogo_clientes.sql para habilitar el catálogo.'
        : 'No se pudo leer el inventario. Vuelve a intentarlo.';
    return { ok: false as const, message };
  }
  const date = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date());
  return { ok: true as const, models: data as CatalogModel[], date, canSaveDescriptions: role === 'admin' };
}

type DescriptionResult =
  | { ok: true; description: string | null }
  | { ok: false; message: string }
  | { ok: false; message: string; current: string | null };

export async function saveCatalogDescription(id: string, expected: string | null, text: string): Promise<DescriptionResult> {
  const { supabase, role } = await requireUser();
  if (role !== 'admin') return { ok: false, message: 'Solo un administrador puede guardar descripciones de productos.' };
  if (!z.uuid().safeParse(id).success || typeof text !== 'string' || (expected !== null && typeof expected !== 'string')) {
    return { ok: false, message: 'El producto o la descripción no son válidos.' };
  }
  const description = text.trim() || null;
  const { data, error } = await supabase.rpc('set_catalog_description', {
    p_product: id, p_expected: expected, p_description: description,
  });
  if (error) return { ok: false, message: error.code === 'PGRST202'
    ? 'Puedes usar esta descripción en el PDF. Para guardarla en el ERP, aplica 018_descripcion_catalogo.sql en Supabase.'
    : 'No se pudo guardar la descripción. Vuelve a intentarlo.' };
  if (data === true) return { ok: true, description };
  const { data: product } = await supabase.from('products').select('description').eq('id', id).maybeSingle();
  if (!product) return { ok: false, message: 'No se pudo consultar la descripción actual del producto.' };
  const current: string | null = product.description;
  return { ok: false, current, message: 'La descripción cambió en otra sesión. Texto guardado: '
    + (current || '(vacío)') + '. Revisa tu texto antes de volver a guardarlo.' };
}
