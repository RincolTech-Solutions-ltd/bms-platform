package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.retail.catalogue.PricesToCheck;
import com.rincoltech.bms.retail.catalogue.internal.PriceCheckApi.ToCheck;
import com.rincoltech.bms.retail.catalogue.internal.PriceCheckApi.ToCheckItem;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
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

    private static final String SELECT = """
            SELECT p.id, p.code, p.description, u.name AS unit, p.sell_minor, p.currency, p.version,
                   c.cost_minor, coalesce(f.floor_minor, c.cost_minor + 1) AS floor_minor,
                   h.old_cost_minor, h.old_sell_minor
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
              -- The margin before the cost last went up: the latest history row that raised the cost.
              LEFT JOIN LATERAL (
                  SELECT h.old_cost_minor, h.old_sell_minor
                    FROM retail_price_history h
                   WHERE h.tenant_id = p.tenant_id AND h.product_id = p.id
                     AND h.old_cost_minor > 0 AND h.old_sell_minor IS NOT NULL AND h.new_cost_minor > h.old_cost_minor
                   ORDER BY h.created_at DESC, h.id DESC
                   LIMIT 1
              ) h ON true
             WHERE p.active
               AND c.cost_minor > 0
               AND p.sell_minor < coalesce(f.floor_minor, c.cost_minor + 1)
            """;

    private final JdbcClient jdbc;

    PriceCheckService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** The HTTP answer: the cost and the floor only to a caller who may read cost. */
    @Transactional(readOnly = true)
    ToCheck read(Collection<UUID> productIds) {
        boolean cost = CatalogueService.mayReadCost();
        List<ToCheckItem> items = list(productIds).stream()
                .map(i -> new ToCheckItem(
                        i.productId(),
                        i.code(),
                        i.description(),
                        i.unit(),
                        i.sellMinor(),
                        cost ? i.costMinor() : null,
                        cost ? i.floorMinor() : null,
                        i.reason(),
                        i.suggestedSellMinor(),
                        i.currency(),
                        i.version()))
                .toList();
        return new ToCheck(items, items.size());
    }

    @Override
    @Transactional(readOnly = true)
    public List<Item> list(Collection<UUID> productIds) {
        boolean some = productIds != null && !productIds.isEmpty();
        JdbcClient.StatementSpec sql =
                jdbc.sql(SELECT + (some ? " AND p.id = ANY(:ids)" : "") + " ORDER BY lower(p.description), p.id");
        if (some) {
            sql = sql.param("ids", productIds.toArray(UUID[]::new));
        }
        List<Row> rows = sql.query((rs, n) -> new Row(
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
        long[] prices = jdbc
                .sql("SELECT sell_minor FROM retail_products WHERE active AND sell_minor > 0")
                .query(Long.class)
                .list()
                .stream()
                .mapToLong(Long::longValue)
                .toArray();
        List<Item> out = new ArrayList<>(rows.size());
        for (Row r : rows) {
            long target = target(r.costMinor(), r.floorMinor(), r.oldCostMinor(), r.oldSellMinor());
            out.add(new Item(
                    r.id(),
                    r.code(),
                    r.description(),
                    r.unit(),
                    r.sellMinor(),
                    r.costMinor(),
                    r.floorMinor(),
                    r.sellMinor() <= r.costMinor() ? BELOW_COST : BELOW_MINIMUM_PROFIT,
                    roundUp(target, step(target, prices)),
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

    /**
     * ADR-171: the business's usual price ending near {@code target}. The prices read are those from a quarter to four times
     * the target (every price of the business when fewer than {@link #FEWEST_NEAR} are that close); the ending is the largest
     * of {@link #STEPS} that at least {@link #SHARE_PERCENT}% of them are a multiple of and that is no more than a tenth of
     * the target, so rounding never adds more than about a tenth. 1 (no rounding) when none fits.
     */
    static long step(long target, long[] prices) {
        long low = target / 4;
        long high = target > Long.MAX_VALUE / 4 ? Long.MAX_VALUE : target * 4;
        long[] near = Arrays.stream(prices).filter(p -> p >= low && p <= high).toArray();
        long[] read = near.length >= FEWEST_NEAR ? near : prices;
        if (read.length == 0) {
            return 1;
        }
        for (long s : STEPS) {
            if (s * 10 > target) {
                continue;
            }
            long multiples = Arrays.stream(read).filter(p -> p % s == 0).count();
            if (multiples * 100 >= (long) read.length * SHARE_PERCENT) {
                return s;
            }
        }
        return 1;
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
