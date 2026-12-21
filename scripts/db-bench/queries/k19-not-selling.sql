-- SellingStockService.quietOf, as #1301 left it (issue #1340): the Not selling list at a branch for a 30 day window. The
-- last sale per item reads every completed sale line at the branch, all time, each one probing its returns on its own.
-- tenant: tenant
WITH last AS (SELECT l.product_id, max(s.sale_date) AS sold_on
                FROM retail_sales s JOIN retail_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id
               WHERE s.branch_id = :'branch' AND s.status = 'completed'
                 AND l.qty > coalesce((SELECT sum(kept_rl.qty) FROM retail_sale_return_lines kept_rl
                        JOIN retail_sale_returns kept_r ON kept_r.tenant_id = kept_rl.tenant_id
                         AND kept_r.id = kept_rl.return_id
                       WHERE kept_rl.tenant_id = l.tenant_id AND kept_rl.sale_line_id = l.id
                         AND kept_r.status = 'completed'), 0)
               GROUP BY l.product_id)
SELECT p.id, p.code, p.description, c.name AS category, u.name AS unit, coalesce(b.qty, 0) AS qty, last.sold_on, p.version
  FROM retail_products p
  LEFT JOIN last ON last.product_id = p.id
  LEFT JOIN retail_stock_balances b ON b.tenant_id = p.tenant_id AND b.product_id = p.id AND b.branch_id = :'branch'
  LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
  LEFT JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id
 WHERE p.active AND CAST(p.created_at AT TIME ZONE 'Africa/Kampala' AS date) < date '2026-09-01'
   AND (last.sold_on IS NULL OR last.sold_on < date '2026-09-01')
   AND (EXISTS (SELECT 1 FROM retail_stock_balances held_b WHERE held_b.tenant_id = p.tenant_id
                 AND held_b.branch_id = :'branch' AND held_b.product_id = p.id)
        OR EXISTS (SELECT 1 FROM retail_stock_movements held_m WHERE held_m.tenant_id = p.tenant_id
                 AND held_m.branch_id = :'branch' AND held_m.product_id = p.id))
   AND NOT (EXISTS (SELECT 1 FROM retail_stock_quiet_hides h WHERE h.tenant_id = p.tenant_id
                 AND h.branch_id = :'branch' AND h.product_id = p.id
                 AND NOT EXISTS (SELECT 1 FROM retail_sales hs JOIN retail_sale_lines hl ON hl.tenant_id = hs.tenant_id
                        AND hl.sale_id = hs.id WHERE hs.tenant_id = p.tenant_id AND hs.branch_id = :'branch'
                        AND hl.product_id = p.id AND hs.status = 'completed' AND hl.created_at > h.hidden_at
                        AND hs.sale_date >= CAST(h.hidden_at AT TIME ZONE 'Africa/Kampala' AS date)
                        AND hl.qty > coalesce((SELECT sum(kept_rl.qty) FROM retail_sale_return_lines kept_rl
                               JOIN retail_sale_returns kept_r ON kept_r.tenant_id = kept_rl.tenant_id
                                AND kept_r.id = kept_rl.return_id
                              WHERE kept_rl.tenant_id = hl.tenant_id AND kept_rl.sale_line_id = hl.id
                                AND kept_r.status = 'completed'), 0))))
 ORDER BY coalesce(b.qty, 0) DESC, lower(p.description), p.id LIMIT 51
