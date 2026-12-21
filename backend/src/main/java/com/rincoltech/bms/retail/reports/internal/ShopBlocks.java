package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;

// JUSTIFICATION-A3: issue #1272 turns shops into columns on five sheets; one helper keeps their order and totals the
// same.
/**
 * The business's shops as columns of a sheet (issue #1272, ADR-202). A {@link Block} is one figure: a column per shop in the
 * order of the shops' codes ("In stock, Shop A"), then its Total. Every sheet has the same shops in the same order. A business
 * with one shop gets the figure as a single column, since its total would say the same.
 *
 * <p>An open shop with nothing on a row reads 0, so its column is always there; a closed shop's cell, or a zero of it, is
 * blank, so the column of a shop closed before it held anything is left out as empty (ADR-192).
 *
 * <p>{@link com.rincoltech.bms.core.reporting.ShopColumns} (ADR-196) holds a whole table of one figure in memory; the data
 * export has several figures on a row and every item and line of the business, so this holds one row at a time.
 */
final class ShopBlocks {

    record Shop(UUID id, String name, boolean open) {}

    private final List<Shop> shops;

    ShopBlocks(List<Shop> shops) {
        this.shops = List.copyOf(shops);
    }

    /**
     * The shops of the bound tenant; a name two shops share is told apart by the code. A shop is open as Item by shop has it
     * (ADR-197, {@code ItemByShopRepository.branches}): active, keeping goods and not closed; any other branch (closed, or an
     * office that keeps no goods) is treated as closed: blank cells, and a column only when it has a figure.
     *
     * <p>Issue #1299: such a branch is left out altogether when nothing was ever recorded at it (no stock, none held for an
     * order (issue #1340), no movement, sale, transfer or cash book entry), so a business with one shop and an office counts
     * one shop: its figures read as single columns, with no Total, as for any business with one shop.
     */
    static ShopBlocks read(JdbcClient jdbc) {
        return new ShopBlocks(jdbc.sql("""
                        SELECT id, name, open FROM (
                          SELECT b.id, b.code,
                                 CASE WHEN count(*) OVER (PARTITION BY lower(b.name)) > 1
                                      THEN b.name || ' (' || b.code || ')' ELSE b.name END AS name,
                                 b.status = 'active' AND b.stocks_goods AND b.closed_at IS NULL AS open,
                                 EXISTS (SELECT 1 FROM retail_stock_balances x
                                          WHERE x.tenant_id = b.tenant_id AND x.branch_id = b.id
                                            AND (x.qty <> 0 OR x.reserved_qty <> 0))
                                 OR EXISTS (SELECT 1 FROM retail_stock_movements x
                                             WHERE x.tenant_id = b.tenant_id AND x.branch_id = b.id)
                                 OR EXISTS (SELECT 1 FROM retail_sales x WHERE x.tenant_id = b.tenant_id AND x.branch_id = b.id)
                                 OR EXISTS (SELECT 1 FROM retail_transfers x WHERE x.tenant_id = b.tenant_id
                                               AND (x.from_branch_id = b.id OR x.to_branch_id = b.id))
                                 OR EXISTS (SELECT 1 FROM retail_expenses x
                                             WHERE x.tenant_id = b.tenant_id AND x.branch_id = b.id)
                                 OR EXISTS (SELECT 1 FROM retail_daily_savings x
                                             WHERE x.tenant_id = b.tenant_id AND x.branch_id = b.id)
                                 OR EXISTS (SELECT 1 FROM retail_cash_bankings x
                                             WHERE x.tenant_id = b.tenant_id AND x.branch_id = b.id)
                                 OR EXISTS (SELECT 1 FROM retail_cash_withdrawals x
                                             WHERE x.tenant_id = b.tenant_id AND x.branch_id = b.id) AS recorded
                            FROM branches b) s
                         WHERE open OR recorded
                         ORDER BY code, id
                        """)
                .query((rs, n) -> new Shop(rs.getObject("id", UUID.class), rs.getString("name"), rs.getBoolean("open")))
                .list());
    }

    List<Shop> shops() {
        return shops;
    }

    /** A figure that adds up over the shops, with its Total. */
    Block block(String key, String label, Kind kind) {
        return new Block(key, label, kind, true);
    }

    /** A figure that does not add up over the shops (an average cost, a reorder level): no Total, and blank when not known. */
    Block each(String key, String label, Kind kind) {
        return new Block(key, label, kind, false);
    }

    /** The columns of several blocks, one block after another. */
    static List<Column> columns(Block... blocks) {
        List<Column> out = new ArrayList<>();
        for (Block b : blocks) {
            out.addAll(b.columns());
        }
        return out;
    }

    final class Block {

        private final String key;
        private final String label;
        private final Kind kind;
        private final boolean adds;
        private final Map<UUID, BigDecimal> values = new HashMap<>();

        private Block(String key, String label, Kind kind, boolean adds) {
            this.key = key;
            this.label = label;
            this.kind = kind;
            this.adds = adds;
        }

        private boolean oneShop() {
            return shops.size() == 1;
        }

        List<Column> columns() {
            List<Column> out = new ArrayList<>();
            for (int i = 0; i < shops.size(); i++) {
                out.add(new Column(
                        key + "_" + (i + 1),
                        oneShop() ? label : label + ", " + shops.get(i).name(),
                        kind));
            }
            if (adds && !oneShop()) {
                out.add(new Column(key + "_total", label + ", Total", kind));
            }
            return out;
        }

        /** Adds the block's column keys to the keys of cost and profit columns. */
        Block keysTo(Set<String> keys) {
            columns().forEach(c -> keys.add(c.key()));
            return this;
        }

        /** Adds an amount of one shop to the row being built; null adds nothing. */
        void add(UUID shop, BigDecimal value) {
            if (shop != null && value != null) {
                values.merge(shop, value, BigDecimal::add);
            }
        }

        void add(UUID shop, Long value) {
            add(shop, value == null ? null : BigDecimal.valueOf(value));
        }

        /** Forgets what was added to the row being built, so it reads 0 (a voided or undone record). */
        void clear() {
            values.clear();
        }

        /** Writes the row's cells, the Total being the shops added up, and starts the next row. */
        void to(List<Object> cells) {
            to(cells, null);
        }

        /** As {@link #to(List)}, with the Total the record itself says, for a row no shop is known for. */
        void to(List<Object> cells, BigDecimal total) {
            BigDecimal sum = BigDecimal.ZERO;
            for (Shop shop : shops) {
                BigDecimal v = values.get(shop.id());
                if (v == null && adds && shop.open()) {
                    v = BigDecimal.ZERO;
                }
                // A zero of a shop that is not open is no figure: blank, so its column can still be dropped.
                if (v != null && !shop.open() && v.signum() == 0) {
                    v = null;
                }
                // With one shop its column is the total too.
                cells.add(cell(oneShop() && total != null ? total : v));
                sum = v == null ? sum : sum.add(v);
            }
            if (adds && !oneShop()) {
                cells.add(cell(total == null ? sum : total));
            }
            values.clear();
        }

        private Object cell(BigDecimal v) {
            return v == null || kind == Kind.QUANTITY ? v : (Object) v.longValueExact();
        }
    }
}
