-- Filtros del catálogo aplicados antes de contar, sumar y paginar las existencias.
BEGIN;
CREATE OR REPLACE FUNCTION public._report_inventory_catalog(p_options jsonb)
RETURNS TABLE(variant_id uuid, category_id text, category text, product text, sku text, size text, color text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT v.id, coalesce(p.category_id::text,'sin-categoria'), coalesce(c.name,'Sin categoría'),
         p.name, v.sku, v.size, v.color
  FROM public.variants v
  JOIN public.products p ON p.id=v.product_id
  LEFT JOIN public.categories c ON c.id=p.category_id
  WHERE (coalesce(p_options->>'category','')='' OR coalesce(p.category_id::text,'sin-categoria')=p_options->>'category')
    AND (coalesce(p_options->>'garment_size','')='' OR v.size=p_options->>'garment_size')
    AND (coalesce(p_options->>'color','')='' OR v.color=p_options->>'color')
$$;

CREATE OR REPLACE FUNCTION public._report_inventory_text_matches(p_text text,p_query text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $$
  SELECT NOT EXISTS (
    SELECT FROM regexp_split_to_table(translate(lower(normalize(btrim(p_query),NFC)),
      'áéíóúüÁÉÍÓÚÜ','aeiouuaeiouu'), '[[:space:]]+') AS words(word)
    WHERE strpos(translate(lower(normalize(p_text,NFC)),'áéíóúüÁÉÍÓÚÜ','aeiouuaeiouu'), word)=0
  )
$$;
REVOKE ALL ON FUNCTION public._report_inventory_catalog(jsonb),public._report_inventory_text_matches(text,text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.report_analysis(p_start date,p_end date,p_tab text,p_options jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_cutoff timestamptz:=coalesce(nullif(p_options->>'as_of','')::timestamptz,statement_timestamp());
 v_from timestamptz;v_until timestamptz;v_prev_start date;v_prev_end date;v_prev_cutoff timestamptz;
 v_days integer;v_page integer:=greatest(1,coalesce((p_options->>'page')::integer,1));
 v_size integer:=least(100,greatest(1,coalesce((p_options->>'size')::integer,50)));
 v_export boolean:=coalesce((p_options->>'export')::boolean,false);
 v_sort text:=coalesce(nullif(p_options->>'sort',''),CASE p_tab WHEN 'inventory' THEN 'low_stock' WHEN 'suppliers' THEN 'purchases' WHEN 'detail' THEN 'newest' ELSE 'sales' END);
 v_q text:=left(trim(coalesce(p_options->>'q','')),80);v_focus text:=coalesce(p_options->>'focus','all');
 v_metric text:=coalesce(p_options->>'metric','sales');v_channel text:=nullif(p_options->>'channel','');
 v_variant text:=nullif(p_options->>'variant','');v_supplier text:=nullif(p_options->>'supplier','');
 v_meta jsonb;v_result jsonb;v_partial boolean;
BEGIN
 PERFORM public.require_admin();
 IF p_start IS NULL OR p_end IS NULL OR p_start>p_end OR p_end-p_start>365
  OR p_end>(statement_timestamp() AT TIME ZONE 'America/Lima')::date THEN
  RAISE EXCEPTION 'Selecciona de 1 a 366 días y no utilices fechas futuras'; END IF;
 IF p_options IS NULL OR jsonb_typeof(p_options)<>'object' THEN RAISE EXCEPTION 'Filtros inválidos'; END IF;
 IF v_cutoff>statement_timestamp() OR v_cutoff<p_end::timestamp AT TIME ZONE 'America/Lima' THEN
  RAISE EXCEPTION 'Corte inválido. Actualiza los datos para consultar el período'; END IF;
 IF v_channel IS NOT NULL AND v_channel NOT IN ('tiktok','whatsapp','directo') THEN RAISE EXCEPTION 'Canal inválido'; END IF;
 IF v_focus NOT IN ('all','low_stock','no_sales') THEN RAISE EXCEPTION 'Filtro de inventario inválido'; END IF;
 IF v_variant IS NOT NULL AND v_variant!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Variante inválida'; END IF;
 IF v_supplier IS NOT NULL AND v_supplier<>'unassigned' AND v_supplier!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Proveedor inválido'; END IF;
 IF p_tab<>'detail' AND (v_channel IS NOT NULL OR v_variant IS NOT NULL OR v_supplier IS NOT NULL) THEN RAISE EXCEPTION 'Usa los filtros de operación en el detalle'; END IF;
 IF p_tab='sales' AND (v_q<>'' OR v_focus<>'all') THEN RAISE EXCEPTION 'Usa la búsqueda desde el detalle de cada indicador'; END IF;
 IF p_tab='detail' AND v_focus<>'all' AND v_metric NOT IN ('physical','available','inventory_value','low_stock','no_sales') THEN RAISE EXCEPTION 'Disponibilidad solo se aplica a inventario'; END IF;
 IF v_export THEN v_page:=1;v_size:=10000; END IF;
 v_days:=p_end-p_start+1;v_prev_end:=p_start-1;v_prev_start:=p_start-v_days;
 v_from:=p_start::timestamp AT TIME ZONE 'America/Lima';v_until:=(p_end+1)::timestamp AT TIME ZONE 'America/Lima';
 v_partial:=(v_cutoff AT TIME ZONE 'America/Lima')::date=p_end;
 v_prev_cutoff:=CASE WHEN v_partial THEN (v_prev_end+(v_cutoff AT TIME ZONE 'America/Lima')::time) AT TIME ZONE 'America/Lima'
  ELSE (v_prev_end+1)::timestamp AT TIME ZONE 'America/Lima' END;
 v_meta:=jsonb_build_object('start',p_start,'end',p_end,'days',v_days,'as_of',v_cutoff,'generated_at',statement_timestamp(),
  'previous_start',v_prev_start,'previous_end',v_prev_end,'previous_cutoff',v_prev_cutoff,'partial_comparison',v_partial,'inventory_at',statement_timestamp());

 IF p_tab='sales' THEN
  IF v_sort NOT IN ('sales','units','profit','discounts','returns') THEN RAISE EXCEPTION 'Orden inválido'; END IF;
  WITH e AS MATERIALIZED (SELECT * FROM public._report_entries(v_prev_start,p_end,v_cutoff,ARRAY['sale','return','payment','refund','expense'])),
  windows(tag,from_at,until_at,cutoff) AS (VALUES ('current',v_from,v_until,v_cutoff),
   ('previous',v_prev_start::timestamp AT TIME ZONE 'America/Lima',p_start::timestamp AT TIME ZONE 'America/Lima',v_prev_cutoff)),
  stats AS (
   SELECT w.tag,coalesce(sum(e.amount) FILTER(WHERE e.kind='sale'),0) sales,
    count(DISTINCT e.order_id) FILTER(WHERE e.kind='sale') orders,
    coalesce(sum(e.amount) FILTER(WHERE e.kind='return'),0) returned,
    coalesce(sum(e.cost) FILTER(WHERE e.kind='sale'),0) cost,
    coalesce(sum(e.recovered_cost) FILTER(WHERE e.kind='return'),0) recovered,
    coalesce(sum(e.amount) FILTER(WHERE e.kind='payment'),0) payments,
    coalesce(sum(e.amount) FILTER(WHERE e.kind='refund'),0) refunds,
    coalesce(sum(e.amount) FILTER(WHERE e.kind='expense'),0) expenses,
    coalesce(sum(e.discount) FILTER(WHERE e.kind='sale'),0) discounts,
    count(*) FILTER(WHERE e.kind='sale' AND NOT e.discount_known) unknown_lines
   FROM windows w LEFT JOIN e ON e.occurred_at>=w.from_at AND e.occurred_at<w.until_at AND e.occurred_at<=w.cutoff GROUP BY w.tag
  ), metrics AS (
   SELECT tag,jsonb_build_object('gross_sales',round(sales,2),'confirmed_orders',orders,'return_value',round(returned,2),
    'net_sales',round(sales-returned,2),'cogs_net',round(cost-recovered,2),'gross_profit_estimate',round(sales-returned-cost+recovered,2),
    'payments',round(payments,2),'refunds_paid',round(refunds,2),'expenses',round(expenses,2),'cash_net',round(payments-refunds-expenses,2),
    'discounts',round(discounts,2),'unknown_discount_lines',unknown_lines) val FROM stats
  ), current_e AS MATERIALIZED (SELECT * FROM e WHERE occurred_at>=v_from),
  days AS (SELECT d::date AS day FROM generate_series(p_start::timestamp,p_end::timestamp,interval '1 day') d),
  day_totals AS (
   SELECT (occurred_at AT TIME ZONE 'America/Lima')::date AS day,
    coalesce(sum(amount) FILTER(WHERE kind='sale'),0) sales,coalesce(sum(amount) FILTER(WHERE kind='payment'),0) payments,
    coalesce(sum(amount) FILTER(WHERE kind='return'),0) returned,count(DISTINCT order_id) FILTER(WHERE kind='sale') orders
   FROM current_e GROUP BY 1
  ), channel_totals AS (
   SELECT channel,coalesce(sum(amount) FILTER(WHERE kind='sale'),0) sales,
    coalesce(sum(amount) FILTER(WHERE kind='return'),0) returned,
    coalesce(sum(cost) FILTER(WHERE kind='sale'),0) cost,coalesce(sum(recovered_cost) FILTER(WHERE kind='return'),0) recovered,
    coalesce(sum(discount) FILTER(WHERE kind='sale'),0) discounts,count(DISTINCT order_id) FILTER(WHERE kind='sale') orders
   FROM current_e WHERE kind IN ('sale','return') GROUP BY channel
  ), products AS MATERIALIZED (
   SELECT v.id variant_id,v.sku,p.name product,v.size,v.color,
    coalesce(sum(e.units) FILTER(WHERE e.kind='sale'),0) units,coalesce(sum(e.amount) FILTER(WHERE e.kind='sale'),0) gross,
    coalesce(sum(e.units) FILTER(WHERE e.kind='return'),0) units_returned,coalesce(sum(e.amount) FILTER(WHERE e.kind='return'),0) returned,
    coalesce(sum(CASE WHEN e.kind='sale' THEN e.amount-e.cost ELSE -e.amount+e.recovered_cost END),0) profit,
    coalesce(sum(e.discount) FILTER(WHERE e.kind='sale'),0) discounts,v.on_hand-v.reserved-v.blocked available
   FROM current_e e JOIN public.variants v ON v.id=e.variant_id JOIN public.products p ON p.id=v.product_id
   WHERE e.kind IN ('sale','return') GROUP BY v.id,p.name
  ), product_stats AS (SELECT count(*) n,coalesce(sum(units),0) units,coalesce(sum(gross),0) gross,
   coalesce(sum(returned),0) returned,coalesce(sum(units_returned),0) units_returned,coalesce(sum(profit),0) profit,coalesce(sum(discounts),0) discounts FROM products),
  product_page AS (SELECT * FROM products ORDER BY
   CASE v_sort WHEN 'sales' THEN gross WHEN 'units' THEN units WHEN 'profit' THEN profit WHEN 'discounts' THEN discounts WHEN 'returns' THEN returned END DESC,sku
   LIMIT v_size OFFSET (least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM product_stats)))-1)*v_size)
  SELECT jsonb_build_object('current',(SELECT val FROM metrics WHERE tag='current'),'previous',(SELECT val FROM metrics WHERE tag='previous'),
   'daily',(SELECT jsonb_agg(jsonb_build_object('day',d.day,'gross_sales',coalesce(t.sales,0),'payments',coalesce(t.payments,0),'returns',coalesce(t.returned,0),
    'net_sales',coalesce(t.sales,0)-coalesce(t.returned,0),'orders',coalesce(t.orders,0)) ORDER BY d.day) FROM days d LEFT JOIN day_totals t USING(day)),
   'channels',(SELECT jsonb_agg(jsonb_build_object('channel',c.channel,'orders',coalesce(t.orders,0),'gross_sales',coalesce(t.sales,0),'returned',coalesce(t.returned,0),
    'net_sales',coalesce(t.sales,0)-coalesce(t.returned,0),'profit',coalesce(t.sales,0)-coalesce(t.returned,0)-coalesce(t.cost,0)+coalesce(t.recovered,0),
    'discounts',coalesce(t.discounts,0),'share',CASE WHEN (SELECT sales FROM stats WHERE tag='current')>0
    THEN round(100*coalesce(t.sales,0)/(SELECT sales FROM stats WHERE tag='current'),2) ELSE NULL END) ORDER BY c.channel)
    FROM unnest(ARRAY['tiktok','whatsapp','directo']) c(channel) LEFT JOIN channel_totals t USING(channel)),
   'products',jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM product_page p),'[]'::jsonb),'count',(SELECT n FROM product_stats),
    'page',least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM product_stats))),'pages',greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM product_stats)),
    'size',v_size,'summary',(SELECT to_jsonb(s)-'n' FROM product_stats s)),
   'receivables',(SELECT jsonb_build_object('count',count(*),'total',coalesce(sum(due),0)) FROM public._report_receivables())) INTO v_result;

 ELSIF p_tab='inventory' THEN
  IF v_sort NOT IN ('low_stock','units','value','sku') THEN RAISE EXCEPTION 'Orden inválido'; END IF;
  WITH rows AS MATERIALIZED (
   SELECT s.*,i.category FROM public._report_stock(p_start,p_end,v_cutoff) s
   JOIN public._report_inventory_catalog(p_options) i USING (variant_id)
   WHERE (v_q='' OR public._report_inventory_text_matches(concat_ws(' ',s.sku,s.product,s.size,s.color,i.category),v_q))
    AND (v_focus<>'low_stock' OR s.low_stock) AND (v_focus<>'no_sales' OR s.no_sales)),
  totals AS (SELECT count(*) n,coalesce(sum(physical),0) physical,coalesce(sum(available),0) available,
   coalesce(sum(reserved),0) reserved,coalesce(sum(blocked),0) blocked,coalesce(sum(sold_units),0) sold_units,coalesce(sum(inventory_value),0) inventory_value,
   count(*) FILTER(WHERE low_stock) low_stock,count(*) FILTER(WHERE no_sales) no_sales FROM rows),
  page_rows AS (SELECT * FROM rows ORDER BY CASE WHEN v_sort='low_stock' THEN low_stock::integer END DESC,
   CASE WHEN v_sort='units' THEN sold_units WHEN v_sort='value' THEN inventory_value END DESC,sku
   LIMIT v_size OFFSET (least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals)))-1)*v_size)
  SELECT jsonb_build_object('current',(SELECT to_jsonb(t)-'n' FROM totals t),'previous',NULL,
   'stock',jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(r)) FROM page_rows r),'[]'::jsonb),'count',(SELECT n FROM totals),
    'page',least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals))),'pages',greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals)),
    'size',v_size,'summary',(SELECT to_jsonb(t)-'n' FROM totals t))) INTO v_result;

  IF NOT v_export THEN
    SELECT v_result || jsonb_build_object('inventory_choices',coalesce(jsonb_agg(to_jsonb(choice)),'[]'::jsonb))
    INTO v_result FROM (
      SELECT DISTINCT category_id,category,product,size,color FROM public._report_inventory_catalog('{}'::jsonb)
    ) choice;
  END IF;

 ELSIF p_tab='suppliers' THEN
  IF v_sort NOT IN ('purchases','deliveries','units','name') THEN RAISE EXCEPTION 'Orden inválido'; END IF;
  WITH rows AS MATERIALIZED (SELECT * FROM public._report_suppliers(p_start,p_end,v_cutoff) s
   WHERE v_q='' OR strpos(lower(s.name),lower(v_q))>0),
  old_rows AS (SELECT * FROM public._report_suppliers(v_prev_start,v_prev_end,v_prev_cutoff) s WHERE v_q='' OR strpos(lower(s.name),lower(v_q))>0),
  totals AS (SELECT count(*) n,coalesce(sum(total),0) purchases,coalesce(sum(deliveries),0) deliveries,coalesce(sum(units),0) units FROM rows),
  page_rows AS (SELECT * FROM rows ORDER BY CASE v_sort WHEN 'purchases' THEN total WHEN 'deliveries' THEN deliveries WHEN 'units' THEN units END DESC,name,supplier_key
   LIMIT v_size OFFSET (least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals)))-1)*v_size)
  SELECT jsonb_build_object('current',(SELECT to_jsonb(t)-'n' FROM totals t),'previous',(SELECT jsonb_build_object('purchases',coalesce(sum(total),0),
    'deliveries',coalesce(sum(deliveries),0),'units',coalesce(sum(units),0)) FROM old_rows),
   'suppliers',jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(r)) FROM page_rows r),'[]'::jsonb),'count',(SELECT n FROM totals),
    'page',least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals))),'pages',greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals)),
    'size',v_size,'summary',(SELECT to_jsonb(t)-'n' FROM totals t))) INTO v_result;

 ELSIF p_tab='detail' THEN
  IF v_metric NOT IN ('sales','orders','returns','net_sales','profit','cogs','discounts','payments','refunds','expenses','cash_net','receivables','physical','available','inventory_value','low_stock','no_sales','purchases')
   OR v_sort NOT IN ('newest','oldest','amount_desc','amount_asc') THEN RAISE EXCEPTION 'Detalle inválido'; END IF;
  IF v_channel IS NOT NULL AND v_metric IN ('expenses','cash_net','physical','available','inventory_value','low_stock','no_sales','purchases') THEN
   RAISE EXCEPTION 'Este indicador no tiene asignación completa por canal'; END IF;
  IF v_variant IS NOT NULL AND v_metric NOT IN ('sales','returns','net_sales','profit','cogs','discounts','physical','available','inventory_value','low_stock','no_sales') THEN
   RAISE EXCEPTION 'No se asignan cobros ni movimientos generales a una variante'; END IF;
  IF v_supplier IS NOT NULL AND v_metric<>'purchases' THEN RAISE EXCEPTION 'Filtro de proveedor no aplicable'; END IF;
  WITH base AS MATERIALIZED (SELECT * FROM public._report_detail_rows(p_start,p_end,v_cutoff,v_metric) r
   WHERE (v_channel IS NULL OR r.channel=v_channel)
    AND (v_variant IS NULL OR r.row_data->>'variant_id'=v_variant)
    AND (NOT (p_options ?| ARRAY['category','garment_size','color']) OR EXISTS (
      SELECT 1 FROM public._report_inventory_catalog(p_options) i WHERE i.variant_id=(r.row_data->>'variant_id')::uuid
    ))
    AND (v_supplier IS NULL OR r.row_data->>'supplier_key'=v_supplier)
    AND (v_focus<>'low_stock' OR (r.row_data->>'low_stock')::boolean IS TRUE)
    AND (v_focus<>'no_sales' OR (r.row_data->>'no_sales')::boolean IS TRUE)),
  filtered AS MATERIALIZED (SELECT * FROM base WHERE v_q='' OR CASE
    WHEN v_metric IN ('physical','available','inventory_value','low_stock','no_sales') THEN EXISTS (
      SELECT 1 FROM public._report_inventory_catalog(p_options) i WHERE i.variant_id=(row_data->>'variant_id')::uuid
      AND public._report_inventory_text_matches(concat_ws(' ',i.sku,i.product,i.size,i.color,i.category),v_q))
    ELSE strpos(lower(CASE WHEN v_metric='purchases' THEN row_data->>'party' ELSE search END),lower(v_q))>0 END),
  totals AS (SELECT count(*) n,coalesce(sum(value),0) total FROM filtered),
  page_rows AS (SELECT * FROM filtered ORDER BY CASE WHEN v_sort='amount_desc' THEN value END DESC,
   CASE WHEN v_sort='amount_asc' THEN value END ASC,CASE WHEN v_sort='oldest' THEN occurred_at END ASC,
   occurred_at DESC,id LIMIT v_size OFFSET (least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals)))-1)*v_size)
  SELECT jsonb_build_object('detail',jsonb_build_object('rows',coalesce((SELECT jsonb_agg(row_data) FROM page_rows),'[]'::jsonb),
   'count',(SELECT n FROM totals),'page',least(v_page,greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals))),
   'pages',greatest(1,(SELECT ceil(n::numeric/v_size)::integer FROM totals)),'size',v_size,
   'total',(SELECT coalesce(sum(value),0) FROM base),'filtered_total',(SELECT total FROM totals),
   'page_total',(SELECT coalesce(sum(value),0) FROM page_rows),'summary','{}'::jsonb,
   'unit',CASE WHEN v_metric IN ('orders','low_stock','no_sales') THEN 'registros' WHEN v_metric IN ('physical','available') THEN 'unidades' ELSE 'PEN' END,
   'scope',CASE WHEN v_metric IN ('receivables','physical','available','inventory_value','low_stock','no_sales') THEN 'current' ELSE 'period' END)) INTO v_result;
 ELSE RAISE EXCEPTION 'Pestaña de reporte no permitida'; END IF;

 IF v_export AND coalesce((v_result->CASE p_tab WHEN 'sales' THEN 'products' WHEN 'inventory' THEN 'stock' WHEN 'suppliers' THEN 'suppliers' ELSE 'detail' END->>'count')::bigint,0)>10000 THEN
  RAISE EXCEPTION 'La exportación supera 10000 filas. Reduce el período o utiliza filtros; no se exportó una lista incompleta'; END IF;
 RETURN v_result||jsonb_build_object('version',2,'tab',p_tab,'meta',v_meta,'options',p_options,
  'capabilities',jsonb_build_object('inventory_filters',true,'supplier_balances',false,'historical_stock',false));
END;
$$;
REVOKE ALL ON FUNCTION public.report_analysis(date,date,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.report_analysis(date,date,text,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
