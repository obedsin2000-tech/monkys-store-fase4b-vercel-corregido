-- Una foto por combinación de modelo y color, compartida por todas sus tallas.
BEGIN;

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS color_photo_ids jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.set_product_color_photo(
  p_product uuid, p_color text, p_expected uuid, p_photo uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_key text := lower(normalize(btrim(p_color), NFC));
  v_photos jsonb;
  v_prefix text;
BEGIN
  PERFORM public.require_admin();
  SELECT color_photo_ids INTO v_photos FROM public.products WHERE id = p_product FOR UPDATE;
  IF NOT FOUND OR v_key IS NULL OR v_key = '' OR (v_photos ->> v_key)::uuid IS DISTINCT FROM p_expected THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.variants
                 WHERE product_id = p_product AND lower(normalize(btrim(color), NFC)) = v_key) THEN
    RETURN false;
  END IF;
  IF p_photo IS NOT NULL THEN
    v_prefix := p_product::text || '/' || p_photo::text || '/';
    IF (SELECT count(*) FROM storage.objects WHERE bucket_id = 'product-reference-photos'
        AND name IN (v_prefix || 'miniatura.webp', v_prefix || 'referencia.webp')) <> 2 THEN
      RAISE EXCEPTION 'La foto y su miniatura deben estar guardadas antes de asociarlas.';
    END IF;
    v_photos := jsonb_set(v_photos, ARRAY[v_key], to_jsonb(p_photo));
  ELSE
    v_photos := v_photos - v_key;
  END IF;
  UPDATE public.products SET color_photo_ids = v_photos WHERE id = p_product;
  INSERT INTO public.audit_events (actor_id, event, entity_id, data)
  VALUES ((SELECT auth.uid()), 'set_product_color_photo', p_product::text,
          jsonb_build_object('color', p_color, 'previous_photo_id', p_expected, 'photo_id', p_photo));
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.set_product_color_photo(uuid,text,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_product_color_photo(uuid,text,uuid,uuid) TO authenticated;

DROP POLICY IF EXISTS product_color_photos_read ON storage.objects;
CREATE POLICY product_color_photos_read ON storage.objects FOR SELECT TO authenticated
USING (bucket_id = 'product-reference-photos' AND (SELECT public.is_active())
  AND EXISTS (
    SELECT 1 FROM public.products p, jsonb_each_text(p.color_photo_ids) f
    WHERE p.id::text = split_part(storage.objects.name, '/', 1)
      AND storage.objects.name IN (p.id::text || '/' || f.value || '/miniatura.webp',
                                   p.id::text || '/' || f.value || '/referencia.webp')
  )
);

DROP POLICY IF EXISTS product_color_photos_keep ON storage.objects;
CREATE POLICY product_color_photos_keep ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
USING (bucket_id <> 'product-reference-photos' OR NOT EXISTS (
  SELECT 1 FROM public.products p, jsonb_each_text(p.color_photo_ids) f
  WHERE p.id::text = split_part(storage.objects.name, '/', 1)
    AND f.value = split_part(storage.objects.name, '/', 2)
));

CREATE OR REPLACE FUNCTION public.customer_catalog_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(model) ORDER BY model.category, model.name, model.id), '[]'::jsonb)
  FROM (
    SELECT p.id, p.name, p.description, p.reference_photo_id AS photo,
           coalesce(c.name, 'Sin categoría') AS category,
           jsonb_agg(jsonb_build_object('color', v.color, 'size', v.size, 'price', v.sale_price)
                     || jsonb_strip_nulls(jsonb_build_object('photo', p.color_photo_ids -> lower(normalize(btrim(v.color), NFC))))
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
NOTIFY pgrst, 'reload schema';
COMMIT;
