-- Issue #1628 (ADR-243, amended): the minimum profit of a price typed for an item that is not saved yet (Quick add). It has no
-- row in retail_products, only a category, so the floor is worked out for a category and a price list. The rule itself does not
-- change and stays in one place: the functions that take an item now read its category and ask these.
-- Row-level security supplies the tenant: plain functions, run as the caller, never SECURITY DEFINER. Expand only: the signatures the
-- release before calls stay and answer as they did.

-- The price list's set, else the category's set, else null (the general bands).
CREATE FUNCTION bms_retail_profit_band_set_in(p_category_id uuid, p_price_list_id uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        (SELECT l.band_set_id
           FROM public.retail_profit_band_set_price_lists l
          WHERE l.price_list_id = p_price_list_id),
        (SELECT c.band_set_id
           FROM public.retail_profit_band_set_categories c
          WHERE c.category_id = p_category_id))
$$;
GRANT EXECUTE ON FUNCTION bms_retail_profit_band_set_in(uuid, uuid) TO bms_app;

-- Cost plus the minimum profit of the band the cost falls in, within the resolved set, else the general bands (V163).
CREATE FUNCTION bms_retail_profit_floor_in(p_cost_minor bigint, p_category_id uuid, p_price_list_id uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        (SELECT p_cost_minor + b.min_profit_minor
           FROM public.retail_profit_bands b
          WHERE b.band_set_id = public.bms_retail_profit_band_set_in(p_category_id, p_price_list_id)
            AND b.from_cost_minor <= p_cost_minor
          ORDER BY b.from_cost_minor DESC
          LIMIT 1),
        (SELECT p_cost_minor + b.min_profit_minor
           FROM public.retail_profit_bands b
          WHERE b.band_set_id IS NULL
            AND b.from_cost_minor <= p_cost_minor
          ORDER BY b.from_cost_minor DESC
          LIMIT 1))
$$;
GRANT EXECUTE ON FUNCTION bms_retail_profit_floor_in(bigint, uuid, uuid) TO bms_app;

CREATE OR REPLACE FUNCTION bms_retail_profit_band_set(p_product_id uuid, p_price_list_id uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT public.bms_retail_profit_band_set_in(
        (SELECT p.category_id FROM public.retail_products p WHERE p.id = p_product_id), p_price_list_id)
$$;

CREATE OR REPLACE FUNCTION bms_retail_profit_floor(p_cost_minor bigint, p_product_id uuid, p_price_list_id uuid)
RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT public.bms_retail_profit_floor_in(
        p_cost_minor, (SELECT p.category_id FROM public.retail_products p WHERE p.id = p_product_id), p_price_list_id)
$$;
