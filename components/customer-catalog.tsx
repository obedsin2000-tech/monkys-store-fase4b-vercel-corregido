'use client';

import { useEffect, useState } from 'react';
import { catalogIssue, catalogSection, type CatalogModel } from '@/lib/customer-catalog';
import { readCustomerCatalog } from '@/lib/customer-catalog-actions';
import { productPhotoUrl } from '@/lib/product-photo';

async function productImage(model: CatalogModel) {
  // Private product photos are read through the same authenticated route as Productos.
  const failure = 'No se pudo cargar la foto de «' + model.name + '». Reintenta o excluye este modelo.';
  try {
    const response = await fetch(productPhotoUrl(model.id, model.photo!, 'ampliada'), { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 750 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error();
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error())), 'image/jpeg', 0.86),
      );
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
    }
  } catch {
    throw new Error(failure);
  }
}

export function CustomerCatalog({ initial }: { initial: CatalogModel[] }) {
  const [inventory, setInventory] = useState(initial);
  const [selected, setSelected] = useState<string[]>(() =>
    [...new Set(initial.map((p) => catalogSection(p.category)))].filter((s) =>
      ['Casacas tácticas', 'Pantalones de trekking'].includes(s),
    ),
  );
  const [excluded, setExcluded] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ url: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  const categories = [...new Set(inventory.map((p) => catalogSection(p.category)))].sort();
  const inSection = (p: CatalogModel) => selected.includes(catalogSection(p.category));
  const included = (p: CatalogModel) => inSection(p) && !excluded.includes(p.id) && !catalogIssue(p);
  function reset() {
    setPreview(null);
    setError('');
    setNotice('');
  }
  async function generate(download: boolean) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await readCustomerCatalog();
      if (!result.ok) throw new Error(result.message);
      setInventory(result.models);
      const models = result.models.filter(included);
      if (!models.length) {
        setPreview(null);
        throw new Error('No hay modelos con foto, precio y stock en la selección.');
      }
      const key = JSON.stringify([result.date, models]);
      if (download && preview?.key === key) {
        const target = document.createElement('a');
        target.href = preview.url;
        target.download = 'Catalogo_MONKYS_STORE_' + result.date.replaceAll('/', '-') + '.pdf';
        document.body.appendChild(target);
        target.click();
        target.remove();
        setNotice('Catálogo listo para compartir.');
        return;
      }
      const { buildCustomerPdf } = await import('@/lib/customer-catalog-pdf');
      const bytes = await buildCustomerPdf(models, result.date, {
        product: productImage,
        async asset(name) {
          const response = await fetch('/catalogo/' + name);
          if (!response.ok) throw new Error('No se pudo cargar la plantilla del catálogo.');
          return new Uint8Array(await response.arrayBuffer());
        },
      });
      setPreview({
        key,
        url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })),
      });
      setNotice(
        download
          ? 'El inventario cambió. Revisa la nueva vista previa y vuelve a descargar.'
          : 'Vista previa lista.',
      );
    } catch (reason) {
      setPreview(null);
      setError(
        reason instanceof Error ? reason.message : 'No se pudo generar el catálogo. Vuelve a intentarlo.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card customer-catalog" aria-label="Generador de catálogo">
      <fieldset disabled={busy}>
        <legend>Categorías</legend>
        {categories.length === 0 && <p>No hay prendas con stock disponible.</p>}
        {categories.map((section) => (
          <label key={section}>
            <input
              type="checkbox"
              checked={selected.includes(section)}
              onChange={(e) => {
                reset();
                setSelected(
                  e.target.checked ? [...selected, section] : selected.filter((s) => s !== section),
                );
              }}
            />{' '}
            {section}
          </label>
        ))}
      </fieldset>
      <details>
        <summary>Revisar modelos ({inventory.filter(included).length} incluidos)</summary>
        <fieldset disabled={busy}>
          <legend>Modelos de las categorías seleccionadas</legend>
          {inventory.filter(inSection).map((model) => {
            const problem = catalogIssue(model);
            return (
              <label key={model.id}>
                <input
                  type="checkbox"
                  checked={included(model)}
                  disabled={Boolean(problem)}
                  onChange={(e) => {
                    reset();
                    setExcluded(
                      e.target.checked ? excluded.filter((id) => id !== model.id) : [...excluded, model.id],
                    );
                  }}
                />
                {model.name}
                {problem && <small> · {problem}. Excluido de la exportación.</small>}
              </label>
            );
          })}
        </fieldset>
      </details>
      <div className="customer-catalog-actions">
        <button className="btn outline" disabled={busy} onClick={() => generate(false)}>
          Generar vista previa
        </button>
        <button className="btn primary" disabled={busy || !preview} onClick={() => generate(true)}>
          Descargar PDF
        </button>
      </div>
      {(notice || busy) && (
        <p role="status">{busy ? 'Consultando el inventario y preparando el catálogo…' : notice}</p>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <>
          <a href={preview.url} target="_blank" rel="noreferrer">
            Abrir vista previa en otra pestaña
          </a>
          <iframe title="Vista previa del catálogo para clientes" src={preview.url + '#toolbar=0'} />
        </>
      )}
    </section>
  );
}
