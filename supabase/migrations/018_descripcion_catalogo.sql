BEGIN;

CREATE OR REPLACE FUNCTION public.set_catalog_description(
  p_product uuid, p_expected text, p_description text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_current text;
  v_description text := nullif(btrim(p_description), '');
BEGIN
  PERFORM public.require_admin();
  SELECT description INTO v_current FROM public.products WHERE id = p_product FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_current IS NOT DISTINCT FROM v_description THEN RETURN true; END IF;
  IF v_current IS DISTINCT FROM p_expected THEN RETURN false; END IF;
  UPDATE public.products SET description = v_description WHERE id = p_product;
  INSERT INTO public.audit_events(actor_id, event, entity_id)
  VALUES ((SELECT auth.uid()), 'set_catalog_description', p_product::text);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.set_catalog_description(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_catalog_description(uuid,text,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
