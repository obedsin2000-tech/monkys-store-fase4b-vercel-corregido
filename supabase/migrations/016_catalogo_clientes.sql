-- Una sola consulta produce la misma lectura de existencias para todas las páginas.
BEGIN;
CREATE OR REPLACE FUNCTION public.customer_catalog_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(model) ORDER BY model.category, model.name, model.id), '[]'::jsonb)
  FROM (
    SELECT p.id, p.name, p.description, p.reference_photo_id AS photo,
           coalesce(c.name, 'Sin categoría') AS category,
           jsonb_agg(jsonb_build_object('color', v.color, 'size', v.size, 'price', v.sale_price)
                     ORDER BY v.color, v.size, v.id) AS variants
    FROM public.products p
    JOIN public.variants v ON v.product_id = p.id
    LEFT JOIN public.categories c ON c.id = p.category_id
    WHERE (SELECT public.is_active()) AND p.active AND v.active
      AND v.on_hand - v.reserved - v.blocked > 0
      AND lower(trim(coalesce(c.name,''))) <> 'prendas outdoor'
    GROUP BY p.id, c.name
  ) model;
$$;
REVOKE ALL ON FUNCTION public.customer_catalog_snapshot() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.customer_catalog_snapshot() TO authenticated;
COMMIT;
