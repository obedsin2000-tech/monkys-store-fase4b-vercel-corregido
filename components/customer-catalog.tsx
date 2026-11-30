'use client';

import { useEffect, useState } from 'react';
import { catalogColors, colorKey, catalogIssue, catalogSection, type CatalogModel } from '@/lib/customer-catalog';
import { readCustomerCatalog, saveCatalogDescription } from '@/lib/customer-catalog-actions';
import { productPhotoUrl } from '@/lib/product-photo';

function photoKey(model: CatalogModel, color: string) {
  return JSON.stringify([model.id, colorKey(color)]);
}

async function productImage(model: CatalogModel, file?: File, photoId = model.photo) {
  // Private product photos are read through the same authenticated route as Productos.
  const failure = 'No se pudo cargar la foto de «' + model.name + '». Reintenta o excluye este modelo.';
  try {
    let source: Blob;
    if (file) {
      source = file;
    } else {
      const response = await fetch(productPhotoUrl(model.id, photoId!, 'ampliada'), { cache: 'no-store' });
      if (!response.ok) throw new Error();
      source = await response.blob();
    }
    const bitmap = await createImageBitmap(source);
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
    throw new Error(file ? 'No se pudo leer «' + file.name + '». Elige otra foto para este color.' : failure);
  }
}

type DescriptionDraft = { text: string; expected: string | null };

export function CustomerCatalog({ initial, canSaveDescriptions = false }: {
  initial: CatalogModel[];
  canSaveDescriptions?: boolean;
}) {
  const [descriptions, setDescriptions] = useState<Record<string, DescriptionDraft>>({});
  const [inventory, setInventory] = useState(initial);
  const [selected, setSelected] = useState<string[]>(() =>
    [...new Set(initial.map((p) => catalogSection(p.category)))].filter((s) =>
      ['Casacas tácticas', 'Pantalones de trekking'].includes(s),
    ),
  );
  const [photos, setPhotos] = useState<Record<string, File>>({});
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
  function withPhotos(model: CatalogModel) {
    return model.photo ? model : { ...model, variants: model.variants.filter((variant) => variant.photo) };
  }
  const selectedModels = inventory.filter(included).map(withPhotos);
  const cardCount = selectedModels.reduce((total, model) => total + catalogColors(model).length, 0);
  function reset() {
    setPreview(null);
    setError('');
    setNotice('');
  }
  async function saveDescription(model: CatalogModel) {
    const draft = descriptions[model.id];
    if (!draft || busy) return;
    reset();
    setBusy(true);
    try {
      const result = await saveCatalogDescription(model.id, draft.expected, draft.text);
      if (!result.ok) {
        if ('current' in result) {
          const current = result.current;
          setInventory((items) => items.map((item) => item.id === model.id ? { ...item, description: current } : item));
          setDescriptions((items) => ({ ...items, [model.id]: { ...draft, expected: current } }));
        }
        setError(result.message);
        return;
      }
      setInventory((items) => items.map((item) => item.id === model.id ? { ...item, description: result.description } : item));
      setDescriptions((items) => {
        const next = { ...items };
        delete next[model.id];
        return next;
      });
      setNotice('Descripción guardada para ' + model.name + '.');
    } catch {
      setError('No se pudo confirmar el guardado. Vuelve a intentarlo.');
    } finally {
      setBusy(false);
    }
  }
  async function generate(download: boolean) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await readCustomerCatalog();
      if (!result.ok) throw new Error(result.message);
      setInventory(result.models);
      const models = result.models.filter(included).map(withPhotos).map((model) => {
        const draft = descriptions[model.id];
        return draft ? { ...model, description: draft.text.trim() || null } : model;
      });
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
        product: (model, photoId) => productImage(model, undefined, photoId),
        colorProduct(model, color) {
          const file = photos[photoKey(model, color)];
          return file ? productImage(model, file) : undefined;
        },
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
        <summary>Revisar modelos ({selectedModels.length} incluidos · {cardCount} fichas por color)</summary>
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
                {!problem && !model.photo && model.variants.some((v) => !v.photo) && <small> · Se incluyen los colores con foto.</small>}
                {problem && <small> · {problem}. Excluido de la exportación.</small>}
              </label>
            );
          })}
        </fieldset>
      </details>
      {selectedModels.length > 0 && (
        <details>
          <summary>Descripciones del catálogo</summary>
          <p>Escribe una descripción por modelo. Aparecerá debajo del nombre en todos sus colores.
            {canSaveDescriptions && ' Guarda el texto para reutilizarlo en tus próximos catálogos.'}
          </p>
          {selectedModels.map((model) => {
            const draft = descriptions[model.id];
            return (
              <fieldset key={model.id} disabled={busy}>
                <label htmlFor={'descripcion-' + model.id}>{model.name}</label>
                <textarea id={'descripcion-' + model.id} rows={2}
                  placeholder="Ej. Bolsillos cargo con tapa."
                  value={draft?.text ?? model.description ?? ''}
                  onChange={(event) => {
                    const text = event.target.value;
                    reset();
                    setDescriptions((items) => {
                      const next = { ...items };
                      if (text === (model.description ?? '')) delete next[model.id];
                      else next[model.id] = { text, expected: items[model.id] ? items[model.id].expected : model.description };
                      return next;
                    });
                  }}
                />
                {canSaveDescriptions && draft && (
                  <button type="button" className="btn outline" onClick={() => saveDescription(model)}>Guardar descripción</button>
                )}
              </fieldset>
            );
          })}
        </details>
      )}
      {selectedModels.length > 0 && (
        <details>
          <summary>Fotos por color para este PDF</summary>
          <p>El catálogo usa las fotos guardadas en Productos. Aquí puedes cambiar una foto solo para este PDF.</p>
          {selectedModels.map((model) => (
            <fieldset disabled={busy} key={model.id}>
              <legend>{model.name}</legend>
              {catalogColors(model).map(({ color }) => {
                const key = photoKey(model, color);
                return (
                  <div key={key}>
                    <label>
                      {color}
                      <input type="file" accept="image/*" onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        reset();
                        setPhotos((previous) => ({ ...previous, [key]: file }));
                      }} />
                    </label>
                    {photos[key] && (
                      <button type="button" className="btn outline" onClick={(event) => {
                        const input = event.currentTarget.parentElement?.querySelector('input');
                        if (input) input.value = '';
                        reset();
                        setPhotos((previous) => {
                          const next = { ...previous };
                          delete next[key];
                          return next;
                        });
                      }}>Quitar {photos[key].name}</button>
                    )}
                  </div>
                );
              })}
            </fieldset>
          ))}
        </details>
      )}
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
