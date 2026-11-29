'use server';

import { requireUser } from '@/lib/auth';
import type { CatalogModel } from '@/lib/customer-catalog';

export async function readCustomerCatalog() {
  const { supabase } = await requireUser();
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
  return { ok: true as const, models: data as CatalogModel[], date };
}
