import { readCustomerCatalog } from '@/lib/customer-catalog-actions';
import { CustomerCatalog } from '@/components/customer-catalog';
import { PageTitle } from '@/components/ui';
import Link from 'next/link';

export default async function CustomerCatalogPage() {
  const inventory = await readCustomerCatalog();
  return (
    <>
      <PageTitle
        title="Catálogo para clientes"
        description="Selecciona las categorías y revisa el PDF antes de descargarlo."
      >
        <Link href="/productos">Volver a productos</Link>
      </PageTitle>
      {inventory.ok ? (
        <CustomerCatalog initial={inventory.models} canSaveDescriptions={inventory.canSaveDescriptions} />
      ) : (
        <section className="card">
          <p role="alert">{inventory.message}</p>
          <Link href="/productos/catalogo">Volver a consultar</Link>
        </section>
      )}
    </>
  );
}
