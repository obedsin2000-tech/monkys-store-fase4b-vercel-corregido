BEGIN;
CREATE FUNCTION public.search_sale_variants(p_query text)
RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  WITH query AS (
    SELECT translate(lower(normalize(trim(p_query), NFC)), 'áéíóúü','aeiouu') AS term
    WHERE length(trim(p_query)) BETWEEN 2 AND 80
  )
  SELECT to_jsonb(v) || jsonb_build_object('products',
           jsonb_build_object('name', p.name, 'product_code', p.product_code))
  FROM public.variants v
  JOIN public.products p ON p.id = v.product_id
  LEFT JOIN public.categories c ON c.id = p.category_id
  CROSS JOIN query q
  WHERE v.active AND p.active AND v.on_hand - v.reserved - v.blocked > 0
    AND NOT EXISTS (
      SELECT FROM regexp_split_to_table(q.term, '[[:space:]]+') AS terms(word)
      WHERE strpos(translate(lower(normalize(concat_ws(' ', v.sku, v.barcode,
        p.product_code, p.name, c.name, v.color, v.size), NFC)), 'áéíóúü','aeiouu'), word) = 0
    )
  ORDER BY CASE WHEN lower(trim(p_query)) IN (lower(v.sku), lower(v.barcode)) THEN 0 ELSE 1 END,
           v.sku, v.id
  LIMIT 50
$$;
REVOKE ALL ON FUNCTION public.search_sale_variants(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_sale_variants(text) TO authenticated;
COMMIT;
