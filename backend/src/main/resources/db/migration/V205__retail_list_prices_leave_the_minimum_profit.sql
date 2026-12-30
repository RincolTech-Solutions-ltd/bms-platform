-- Issue #1787 (ADR-020 decision 5, amended; ADR-243 decision 14): a price in a price list is the owner's own decision, so the minimum
-- profit of the general bands and of a category does not hold it. A list with no set of its own is held to the buying price: its floor is
-- the cost, and a price equal to it is allowed. A list with a set of its own keeps that set, as before.
--
-- The rule stays in the two functions of V200, which every reader asks. No row changes. The signatures stay, so the release
-- before runs on them; until it is replaced it lets whoever may change a price at the sale go down to the cost on a line priced from such a
-- list, since the price in the list as the least for staff is held by the new release (SalesPricing).

-- A price list's own set, or null when it has none; without a list the category's set, or null for the general bands.
CREATE OR REPLACE FUNCTION bms_retail_profit_band_set_in(p_category_id uuid, p_price_list_id uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT CASE WHEN p_price_list_id IS NOT NULL
        THEN (SELECT l.band_set_id
                FROM public.retail_profit_band_set_price_lists l
               WHERE l.price_list_id = p_price_list_id)
        ELSE (SELECT c.band_set_id
                FROM public.retail_profit_band_set_categories c
               WHERE c.category_id = p_category_id)
        END
$$;

-- The cost itself for a list with no set; else the cost plus the minimum profit of the band it falls in, within the resolved set, else the
-- general bands (V163). Null when no band applies: then a price must be above the cost.
CREATE OR REPLACE FUNCTION bms_retail_profit_floor_in(p_cost_minor bigint, p_category_id uuid, p_price_list_id uuid) RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN p_price_list_id IS NOT NULL
             AND public.bms_retail_profit_band_set_in(p_category_id, p_price_list_id) IS NULL
        THEN p_cost_minor
        ELSE coalesce(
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
        END
$$;

-- What a line sold offline would have come to at the owner's price, when it was sold for less: Where money is leaking counts the
-- difference. Null for every clash before this and for every other kind. It is never a figure of the cost. A column with no default is a
-- catalogue change, and the release before does not name it.
SET LOCAL lock_timeout = '5s';
ALTER TABLE retail_sale_clashes ADD COLUMN least_total_minor bigint CHECK (least_total_minor >= 0);
