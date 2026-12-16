package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.retail.catalogue.PricesToCheck;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
import com.rincoltech.bms.retail.catalogue.internal.PriceCheckApi.ToCheck;
import com.rincoltech.bms.retail.catalogue.internal.PriceCheckApi.ToCheckItem;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Prices to check (issue #1145, ADR-171, FR-RET-122): the items whose own selling price no longer clears the cost or
 * the minimum profit, usually because a delivery came in at a higher cost, each with a suggested new price. Read only:
 * the price itself changes through the one audited price change, {@code POST /retail/products/{id}/prices}
 * ({@link CatalogueService#editPrices}), never here.
 */
@Service
class PriceCheckService implements PricesToCheck {

    /**
     * The price endings a business may round to, in minor units, largest first (ADR-171). UGX has no minor unit, so these
     * are shillings: a shop whose prices end in 000 rounds to 1,000, one whose prices end in 500 rounds to 500.
     */
    static final long[] STEPS = {10_000, 5_000, 1_000, 500, 100, 50, 10, 5};

    /** A step is the business's ending when at least this share of its nearby prices are multiples of it (80%). */
    static final int SHARE_PERCENT = 80;

    /** Fewer nearby prices than this and every price of the business is read instead. */
    static final int FEWEST_NEAR = 5;

    /** ADR-171 decision 6: a shilling price is never suggested finer than 50, whatever the shop's other prices end in. */
    static final long UGX_LEAST_STEP = 50;

    private static final String SELECT = """
            SELECT p.id, p.code, p.description, u.name AS unit, p.sell_minor, p.currency, p.version,
                   c.cost_minor, coalesce(f.floor_minor, c.cost_minor + 1) AS floor_minor,
                   h.old_cost_minor, h.old_sell_minor, h.source, h.source_id
              FROM retail_products p
              JOIN retail_units u ON u.id = p.unit_id
              -- ADR-171: the higher of the last price paid and the highest average of a branch that holds the item, so an
              -- item a sale would refuse at any branch (ADR-079: a sale reads its branch's average) is listed.
              CROSS JOIN LATERAL (
                  SELECT greatest(p.cost_minor, coalesce(
                      (SELECT max(b.avg_cost_minor) FROM retail_stock_balances b
                        WHERE b.tenant_id = p.tenant_id AND b.product_id = p.id AND b.qty > 0), 0)) AS cost_minor
              ) c
              -- The floor a walk-in sale reads (ADR-020 decision 5 as amended): the category's set, else the general bands;
              -- null with no band, and then the price must be above the cost.
              CROSS JOIN LATERAL (SELECT bms_retail_profit_floor(c.cost_minor, p.id, NULL::uuid) AS floor_minor) f
              -- The margin kept (ADR-171 decision 4): from the rise that made the price too low, the latest rise of the last
              -- price paid before which the selling price still cleared the floor of the cost then, and only while the
              -- selling price has not been changed since it. A rise from a delivery that was voided since is undone, so never
              -- the one. RAISED_BY reads the same row: a delivery made the item too low only when its rise is this one.
              LEFT JOIN LATERAL (
                  SELECT h.old_cost_minor, h.old_sell_minor, h.source, h.source_id
                    FROM retail_price_history h
                   WHERE h.tenant_id = p.tenant_id AND h.product_id = p.id
                     AND h.old_cost_minor > 0 AND h.old_sell_minor IS NOT NULL AND h.new_cost_minor > h.old_cost_minor
                     AND h.old_sell_minor >= coalesce(bms_retail_profit_floor(h.old_cost_minor, p.id, NULL::uuid),
                                                      h.old_cost_minor + 1)
                     AND NOT EXISTS (SELECT 1 FROM retail_stock_movements m
                                       JOIN retail_stock_movements v
                                         ON v.tenant_id = m.tenant_id AND v.reverses_movement_id = m.id
                                      WHERE m.tenant_id = p.tenant_id AND m.source_type IN (:deliveryTypes)
                                        AND m.source_id = h.source_id AND m.product_id = p.id AND m.kind = 'purchase')
                     AND NOT EXISTS (SELECT 1 FROM retail_price_history r
                                      WHERE r.tenant_id = p.tenant_id AND r.product_id = p.id
                                        AND (r.created_at, r.id) > (h.created_at, h.id)
                                        AND r.new_sell_minor IS DISTINCT FROM r.old_sell_minor)
                   ORDER BY h.created_at DESC, h.id DESC
                   LIMIT 1
              ) h ON true
             WHERE p.tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
               AND p.active
               AND p.sell_minor > 0
               AND c.cost_minor > 0
               AND p.sell_minor < coalesce(f.floor_minor, c.cost_minor + 1)
            """;

    /**
     * The source types of a delivery's stock movements: a cash purchase and a goods receipt. Each is voided by reversing every
     * one of its purchase movements, so a delivery with a reversed purchase movement is a voided one.
     */
    static final List<String> DELIVERY_TYPES = List.of("retail.purchase", "retail.goods_receipt");

    /**
     * ADR-171 decision 1: asked about one delivery, only the items it made too low. Every delivery sets the last price paid
     * to its own cost, so it made an item too low only by putting the last price paid up (its price history row) from a
     * cost the selling price then still cleared: a delivery at no higher cost leaves the cost checked where it was, since
     * the branch average it moves stays at or below its own cost, and an item already too low before it is not its doing.
     * Its rise is the one that made the price too low only while it is the item's latest such rise and the selling price
     * has not been changed since (the margin LATERAL's row): once the owner repriced, or a later delivery made the price too
     * low again, an older delivery's page lists nothing. A delivery that was voided raised nothing (the LATERAL passes over
     * its rise).
     */
    private static final String RAISED_BY = """
               AND h.source = 'purchase' AND h.source_id = CAST(:delivery AS uuid)
            """;

    /** Whether a tenant is bound to this transaction: the port answers nothing without one (fails closed). */
    private static final String TENANT_BOUND = "SELECT coalesce(current_setting('app.tenant_id', true), '') <> ''";

    private final JdbcClient jdbc;

    PriceCheckService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** The HTTP answer; the route needs retail.profit.read as well, so the cost and the floor are always there. */
    @Transactional(readOnly = true)
    ToCheck read(UUID deliveryId) {
        List<ToCheckItem> items = (deliveryId == null ? list() : raisedBy(deliveryId))
                .stream()
                        .map(i -> new ToCheckItem(
                                i.productId(),
                                i.code(),
                                i.description(),
                                i.unit(),
                                i.sellMinor(),
                                i.costMinor(),
                                i.floorMinor(),
                                i.reason(),
                                i.suggestedSellMinor(),
                                i.currency(),
                                i.version()))
                        .toList();
        return new ToCheck(items, items.size());
    }

    @Override
    @Transactional(readOnly = true)
    public List<Item> list() {
        return items(null);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Item> raisedBy(UUID deliveryId) {
        return items(deliveryId);
    }

    private List<Item> items(UUID deliveryId) {
        // A caller with no tenant bound (a job run outside TenantJobs, a role past row-level security) gets nothing
        // rather than every business's items; the main query names the tenant too.
        if (!jdbc.sql(TENANT_BOUND).query(Boolean.class).single()) {
            return List.of();
        }
        List<Row> rows = jdbc.sql(
                        SELECT + (deliveryId == null ? "" : RAISED_BY) + " ORDER BY lower(p.description), p.id")
                .param("delivery", deliveryId)
                .param("deliveryTypes", DELIVERY_TYPES)
                .query((rs, n) -> new Row(
                        rs.getObject("id", UUID.class),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getString("unit"),
                        rs.getLong("sell_minor"),
                        rs.getString("currency"),
                        rs.getInt("version"),
                        rs.getLong("cost_minor"),
                        rs.getLong("floor_minor"),
                        rs.getObject("old_cost_minor", Long.class),
                        rs.getObject("old_sell_minor", Long.class)))
                .list();
        if (rows.isEmpty()) {
            return List.of();
        }
        // The tenant's own prices: row-level security already keeps to them, the predicate is defence in depth.
        long[] prices = jdbc.sql("""
                        SELECT sell_minor FROM retail_products
                         WHERE tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
                           AND active AND sell_minor > 0
                         ORDER BY sell_minor
                        """).query(Long.class).list().stream()
                .mapToLong(Long::longValue)
                .toArray();
        // One step per order of magnitude of the target, worked out once whatever the number of rows.
        Map<Integer, Long> steps = new HashMap<>();
        List<Item> out = new ArrayList<>(rows.size());
        for (Row r : rows) {
            long target = target(r.costMinor(), r.floorMinor(), r.oldCostMinor(), r.oldSellMinor());
            long step = steps.computeIfAbsent(decade(target), k -> step(target, prices));
            long suggested = suggest(target, step, r.currency());
            out.add(new Item(
                    r.id(),
                    r.code(),
                    r.description(),
                    r.unit(),
                    r.sellMinor(),
                    r.costMinor(),
                    r.floorMinor(),
                    r.sellMinor() <= r.costMinor() ? BELOW_COST : BELOW_MINIMUM_PROFIT,
                    suggested,
                    r.currency(),
                    r.version()));
        }
        return out;
    }

    /**
     * ADR-171: the price before rounding. The margin from before the cost went up is kept as a ratio (old selling price over
     * old cost, applied to the cost now, rounded up), and never below the floor; with no earlier cost to compare, the floor.
     */
    static long target(long costMinor, long floorMinor, Long oldCostMinor, Long oldSellMinor) {
        long kept = 0;
        if (oldCostMinor != null && oldSellMinor != null && oldCostMinor > 0) {
            BigInteger[] qr = BigInteger.valueOf(costMinor)
                    .multiply(BigInteger.valueOf(oldSellMinor))
                    .divideAndRemainder(BigInteger.valueOf(oldCostMinor));
            BigInteger up = qr[1].signum() == 0 ? qr[0] : qr[0].add(BigInteger.ONE);
            kept = up.bitLength() < 63 ? up.longValue() : Long.MAX_VALUE;
        }
        return Math.max(kept, floorMinor);
    }

    /** The order of magnitude of {@code value}: 0 for 1 to 9, 3 for 1,000 to 9,999. */
    static int decade(long value) {
        int k = 0;
        for (long v = value; v >= 10; v /= 10) {
            k++;
        }
        return k;
    }

    /**
     * ADR-171 decision 6: the business's usual price ending for a target of {@code target}'s order of magnitude (10^k). The
     * prices read are those from a quarter of 10^k to four times 10^(k+1) (every price of the business when fewer than
     * {@link #FEWEST_NEAR} are that close); the ending is the largest of {@link #STEPS} that is no more than 10^k (an ending
     * is never bigger than the price itself) and that at least {@link #SHARE_PERCENT}% of them are a multiple of. 1 (no
     * rounding) when none fits; the caller raises it to the currency's least step.
     */
    static long step(long target, long[] prices) {
        long unit = 1;
        for (int i = decade(target); i > 0; i--) {
            unit *= 10;
        }
        long low = unit / 4;
        long high = unit > Long.MAX_VALUE / 40 ? Long.MAX_VALUE : unit * 40;
        long[] near = Arrays.stream(prices).filter(p -> p >= low && p <= high).toArray();
        long[] read = near.length >= FEWEST_NEAR ? near : prices;
        if (read.length == 0) {
            return 1;
        }
        for (long s : STEPS) {
            if (s > unit) {
                continue;
            }
            long multiples = Arrays.stream(read).filter(p -> p % s == 0).count();
            if (multiples * 100 >= (long) read.length * SHARE_PERCENT) {
                return s;
            }
        }
        return 1;
    }

    /**
     * The suggested price: {@code target} rounded up to {@code step}, never finer than the currency's least step (50 for
     * UGX), and never above the most a price may be ({@link RetailCatalogue#MAX_AMOUNT_MINOR}).
     */
    static long suggest(long target, long step, String currency) {
        long least = "UGX".equals(currency) ? UGX_LEAST_STEP : 1;
        return Math.min(roundUp(target, Math.max(step, least)), RetailCatalogue.MAX_AMOUNT_MINOR);
    }

    /** Up to the next multiple of {@code step}: a suggestion never goes below the floor it was worked out from. */
    static long roundUp(long value, long step) {
        long rest = value % step;
        if (rest == 0) {
            return value;
        }
        long up = value - rest + step;
        return up < value ? value : up;
    }

    private record Row(
            UUID id,
            String code,
            String description,
            String unit,
            long sellMinor,
            String currency,
            int version,
            long costMinor,
            long floorMinor,
            Long oldCostMinor,
            Long oldSellMinor) {}
}
