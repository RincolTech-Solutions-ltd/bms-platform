package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.ledger.LedgerAccounts;
import com.rincoltech.bms.core.ledger.PaymentMethods;
import com.rincoltech.bms.core.reporting.DataExportSection.ReadMe;
import com.rincoltech.bms.core.reporting.DataExportSheets;
import com.rincoltech.bms.core.reporting.DataExportSheets.Rows;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Date;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * The two combined sheets that open the retail part of "Download my data" (issue #1272, ADR-202), the way the shop's old
 * AppSheet "product descriptions" read: <b>Overview</b>, one row per item with its details, then a block of figures per shop
 * (quantity available, sold, purchased and used or spoilt, sales, cost of sales and profit) and the same block for every shop
 * together; and <b>Shops at a glance</b>, one row per shop and one for all of them, with the value of the stock, the sales,
 * the profit, the expenses, the savings, the banking and the cash in hand.
 *
 * <p>The quantities available and the stock values are today's; every other figure is for the period the copy was asked for
 * ({@link DataExportSheets#from}), read from the same rows as the reports: sales and cost of sales are the completed sale
 * lines net of customer returns ({@link SalesAnalysisRepository#NET_LINES}), gross profit is sales less cost of sales, and net
 * profit is gross profit less own use and damage at cost, bad debts and expenses, as the profit drill counts them (ADR-194).
 * Quantities are in each item's own unit. Every amount is a whole number and every column stays, so a shop with nothing in
 * the period still has its block of zeros. Cost, profit, savings and cash in hand go only into a copy whose reader may see
 * buying prices (ADR-191, ADR-022 decision 13).
 */
@Component
class RetailDataOverview {

    static final String TENANT = "current_setting('app.tenant_id')::uuid";

    /** A shop of the business in the order of its columns: the head office first, then by code. */
    record Shop(UUID id, String name) {}

    private final JdbcClient jdbc;
    private final LedgerAccounts ledger;
    private final PaymentMethods methods;

    RetailDataOverview(JdbcClient jdbc, LedgerAccounts ledger, PaymentMethods methods) {
        this.jdbc = jdbc;
        this.ledger = ledger;
        this.methods = methods;
    }

    static List<ReadMe> readMe() {
        return List.of(
                new ReadMe(
                        "Overview",
                        "One row per item: its details, then for each shop the quantity available today, and sold,"
                                + " purchased and used or spoilt in the period, with the sales, the cost of sales and the"
                                + " profit; then the same for all shops together. Sales are net of returns.",
                        "Product code"),
                new ReadMe(
                        "Shops at a glance",
                        "One row per shop and one for all shops: stock value today at cost and at selling price, and for"
                                + " the period the sales, gross profit, net profit (after own use and damage, bad debts"
                                + " and expenses), expenses, savings, banked, and the cash in hand at the end.",
                        "Shop"));
    }

    /** Every shop of the business, open or closed, in column order. */
    List<Shop> shops() {
        return jdbc.sql("SELECT id, name FROM branches ORDER BY is_head_office DESC, code, id")
                .query((rs, n) -> new Shop(rs.getObject("id", UUID.class), rs.getString("name")))
                .list();
    }

    /** The column of each shop by its id. */
    static Map<UUID, Integer> index(List<Shop> shops) {
        Map<UUID, Integer> at = new HashMap<>();
        for (int i = 0; i < shops.size(); i++) {
            at.put(shops.get(i).id(), i);
        }
        return at;
    }

    /**
     * A column per shop, then a Total column (ADR-202). Keys are {@code <key>_1} to {@code <key>_n} and {@code <key>_total};
     * a label is the shop's name with {@code label} after it, or the name alone when {@code label} is blank.
     */
    static List<Column> perShop(List<Shop> shops, String key, String label, Kind kind) {
        List<Column> columns = new ArrayList<>();
        String after = label.isBlank() ? "" : " " + label;
        for (int i = 0; i < shops.size(); i++) {
            columns.add(new Column(key + "_" + (i + 1), shops.get(i).name() + after, kind));
        }
        columns.add(new Column(key + "_total", "Total" + after, kind));
        return columns;
    }

    /**
     * The condition that keeps a date column to the period, with its two dates added to {@code args}; nothing for All
     * time.
     */
    static String during(DataExportSheets sheets, String column, List<Object> args) {
        if (sheets.from() == null) {
            return "";
        }
        args.add(Date.valueOf(sheets.from()));
        args.add(Date.valueOf(sheets.to()));
        return " AND " + column + " BETWEEN ? AND ?";
    }

    void write(DataExportSheets sheets) {
        List<Shop> shops = shops();
        overview(sheets, shops);
        sheets.checkpoint();
        glance(sheets, shops);
    }

    // ---- Overview ----------------------------------------------------------------------------------

    /** The figures of one block: a shop's, or every shop's together. */
    static final class Block {
        BigDecimal available = BigDecimal.ZERO;
        BigDecimal sold = BigDecimal.ZERO;
        BigDecimal purchased = BigDecimal.ZERO;
        BigDecimal used = BigDecimal.ZERO;
        long sales;
        long cost;

        void add(Block b) {
            available = available.add(b.available);
            sold = sold.add(b.sold);
            purchased = purchased.add(b.purchased);
            used = used.add(b.used);
            sales += b.sales;
            cost += b.cost;
        }
    }

    /** One item of the Overview with its block per shop. */
    private record Item(Object[] details, Block[] shops) {}

    /** The seven figures of a block, as the block's columns are ordered. */
    private static final String[][] BLOCK = {
        {"available", "qty available"},
        {"sold", "qty sold"},
        {"purchased", "qty purchased"},
        {"used", "qty used or spoilt"},
        {"sales", "sales"},
        {"cost_of_sales", "cost of sales"},
        {"profit", "profit"}
    };

    /** The columns of a block: the four quantities, then sales, cost of sales and profit. */
    private static void block(List<Column> columns, Set<String> costs, String key, String name) {
        for (int i = 0; i < BLOCK.length; i++) {
            String k = key + "_" + BLOCK[i][0];
            columns.add(new Column(k, name + " " + BLOCK[i][1], i < 4 ? Kind.QUANTITY : Kind.MONEY));
            if (i >= 5) {
                costs.add(k);
            }
        }
    }

    private static void cells(List<Object> row, Block b) {
        row.add(b.available);
        row.add(b.sold);
        row.add(b.purchased);
        row.add(b.used);
        row.add(b.sales);
        row.add(b.cost);
        row.add(b.sales - b.cost);
    }

    private void overview(DataExportSheets sheets, List<Shop> shops) {
        List<Column> columns = new ArrayList<>(List.of(
                new Column("product_code", "Product code", Kind.TEXT),
                new Column("category", "Category", Kind.TEXT),
                new Column("product", "Product", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT),
                new Column("unit_cost", "Unit cost", Kind.MONEY),
                new Column("selling_price", "Selling price", Kind.MONEY)));
        Set<String> costs = new HashSet<>(Set.of("unit_cost"));
        for (int i = 0; i < shops.size(); i++) {
            block(columns, costs, "shop_" + (i + 1), shops.get(i).name());
        }
        block(columns, costs, "total", "Total");
        Rows rows = sheets.table("overview", "Overview", columns, Set.of(), costs);

        Map<UUID, Integer> at = index(shops);
        Map<UUID, Item> items = new LinkedHashMap<>();
        jdbc.sql("""
                        SELECT p.id, p.code, c.name AS category, p.description, u.name AS unit, p.cost_minor,
                               p.sell_minor
                          FROM retail_products p
                          LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
                          LEFT JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id
                         ORDER BY p.code, p.id
                        """).query(rs -> {
            Block[] blocks = new Block[shops.size()];
            for (int i = 0; i < blocks.length; i++) {
                blocks[i] = new Block();
            }
            items.put(
                    rs.getObject("id", UUID.class),
                    new Item(
                            new Object[] {
                                rs.getString("code"),
                                rs.getString("category"),
                                rs.getString("description"),
                                rs.getString("unit"),
                                rs.getObject("cost_minor", Long.class),
                                rs.getObject("sell_minor", Long.class)
                            },
                            blocks));
        });

        // Today's stock, whatever the period.
        jdbc.sql("SELECT product_id, branch_id, qty FROM retail_stock_balances").query(rs -> {
            Block b = blockOf(items, at, rs.getObject("product_id", UUID.class), rs.getObject("branch_id", UUID.class));
            if (b != null) {
                b.available = b.available.add(rs.getBigDecimal("qty"));
            }
        });

        // Sold, sales and cost of sales: completed sale lines net of returns, on the day of the sale or the return.
        List<Object> args = new ArrayList<>();
        String sql = "SELECT l.product_id, s.branch_id, sum(l.qty) AS qty, sum(l.line_total_minor) AS sales,"
                + " sum(l.line_cost_minor) AS cost FROM " + SalesAnalysisRepository.NET_LINES
                + " WHERE s.tenant_id = " + TENANT + " AND s.status = 'completed'"
                + during(sheets, "s.sale_date", args) + " GROUP BY l.product_id, s.branch_id";
        jdbc.sql(sql).params(args).query(rs -> {
            Block b = blockOf(items, at, rs.getObject("product_id", UUID.class), rs.getObject("branch_id", UUID.class));
            if (b != null) {
                b.sold = b.sold.add(rs.getBigDecimal("qty"));
                b.sales += rs.getLong("sales");
                b.cost += rs.getLong("cost");
            }
        });

        // Purchased: what restocks and goods receipts that stand put into each shop, on the day of the document.
        args = new ArrayList<>();
        sql = "SELECT m.product_id, m.branch_id, sum(m.qty) AS qty FROM retail_stock_movements m"
                + " JOIN retail_purchases pu ON pu.tenant_id = m.tenant_id AND pu.id = m.source_id"
                + " WHERE m.tenant_id = " + TENANT + " AND m.source_type = 'retail.purchase' AND m.kind = 'purchase'"
                + " AND NOT EXISTS (SELECT 1 FROM retail_purchase_voids v WHERE v.tenant_id = pu.tenant_id"
                + " AND v.purchase_id = pu.id)" + during(sheets, "pu.purchased_on", args)
                + " GROUP BY m.product_id, m.branch_id"
                + " UNION ALL"
                + " SELECT m.product_id, m.branch_id, sum(m.qty) FROM retail_stock_movements m"
                + " JOIN retail_goods_receipts gr ON gr.tenant_id = m.tenant_id AND gr.id = m.source_id"
                + " WHERE m.tenant_id = " + TENANT + " AND m.source_type = 'retail.goods_receipt'"
                + " AND m.kind = 'purchase' AND gr.voided_on IS NULL" + during(sheets, "gr.received_on", args)
                + " GROUP BY m.product_id, m.branch_id";
        jdbc.sql(sql).params(args).query(rs -> {
            Block b = blockOf(items, at, rs.getObject("product_id", UUID.class), rs.getObject("branch_id", UUID.class));
            if (b != null) {
                b.purchased = b.purchased.add(rs.getBigDecimal("qty"));
            }
        });

        // Used or spoilt: own use and damage reports that were not undone, on the day they happened.
        args = new ArrayList<>();
        sql = "SELECT l.product_id, ur.branch_id, sum(l.qty) AS qty FROM retail_usage_lines l"
                + " JOIN retail_usage_reports ur ON ur.tenant_id = l.tenant_id AND ur.id = l.report_id"
                + " WHERE l.tenant_id = " + TENANT
                + " AND NOT EXISTS (SELECT 1 FROM retail_usage_undos d WHERE d.tenant_id = ur.tenant_id"
                + " AND d.report_id = ur.id)" + during(sheets, "ur.occurred_on", args)
                + " GROUP BY l.product_id, ur.branch_id";
        jdbc.sql(sql).params(args).query(rs -> {
            Block b = blockOf(items, at, rs.getObject("product_id", UUID.class), rs.getObject("branch_id", UUID.class));
            if (b != null) {
                b.used = b.used.add(rs.getBigDecimal("qty"));
            }
        });

        for (Item item : items.values()) {
            List<Object> row = new ArrayList<>(Arrays.asList(item.details()));
            Block total = new Block();
            for (Block b : item.shops()) {
                cells(row, b);
                total.add(b);
            }
            cells(row, total);
            rows.row(row.toArray());
        }
    }

    private static Block blockOf(Map<UUID, Item> items, Map<UUID, Integer> at, UUID product, UUID branch) {
        Item item = items.get(product);
        Integer shop = at.get(branch);
        return item == null || shop == null ? null : item.shops()[shop];
    }

    // ---- Shops at a glance -------------------------------------------------------------------------

    /** The figures of one shop, or of all of them, for Shops at a glance. */
    static final class Glance {
        long stockAtCost;
        long stockAtPrice;
        long sales;
        long cost;
        long ownUse;
        long badDebts;
        long expenses;
        long savings;
        long banked;
        long cash;

        void add(Glance g) {
            stockAtCost += g.stockAtCost;
            stockAtPrice += g.stockAtPrice;
            sales += g.sales;
            cost += g.cost;
            ownUse += g.ownUse;
            badDebts += g.badDebts;
            expenses += g.expenses;
            savings += g.savings;
            banked += g.banked;
            cash += g.cash;
        }

        long gross() {
            return sales - cost;
        }

        /** Gross profit less own use and damage, bad debts and expenses (ADR-194). */
        long net() {
            return gross() - ownUse - badDebts - expenses;
        }
    }

    /** One sum per shop, added to each shop's figures by {@code into}. */
    private interface Into {
        void add(Glance g, long amount);
    }

    private void sums(String sql, List<Object> args, Map<UUID, Glance> by, Into into) {
        jdbc.sql(sql).params(args).query(rs -> {
            Glance g = by.get(rs.getObject("branch_id", UUID.class));
            if (g != null) {
                into.add(g, rs.getLong("amount"));
            }
        });
    }

    /** The sum of {@code amount} of a cash book table per shop over the period, voided rows left out. */
    private void cashBook(DataExportSheets sheets, String table, Map<UUID, Glance> by, Into into) {
        List<Object> args = new ArrayList<>();
        sums(
                "SELECT branch_id, sum(amount_minor) AS amount FROM " + table + " WHERE tenant_id = " + TENANT
                        + " AND voided_at IS NULL" + during(sheets, "business_date", args) + " GROUP BY branch_id",
                args,
                by,
                into);
    }

    private void glance(DataExportSheets sheets, List<Shop> shops) {
        Rows rows = sheets.table(
                "shops_at_a_glance",
                "Shops at a glance",
                List.of(
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("stock_at_cost", "Stock value at cost", Kind.MONEY),
                        new Column("stock_at_price", "Stock value at selling price", Kind.MONEY),
                        new Column("sales", "Sales", Kind.MONEY),
                        new Column("cost_of_sales", "Cost of sales", Kind.MONEY),
                        new Column("gross_profit", "Gross profit", Kind.MONEY),
                        new Column("net_profit", "Net profit", Kind.MONEY),
                        new Column("expenses", "Expenses", Kind.MONEY),
                        new Column("savings", "Savings", Kind.MONEY),
                        new Column("banked", "Banked", Kind.MONEY),
                        new Column("cash_in_hand", "Cash in hand", Kind.MONEY)),
                Set.of(),
                Set.of("stock_at_cost", "cost_of_sales", "gross_profit", "net_profit", "savings", "cash_in_hand"));

        Map<UUID, Glance> by = new LinkedHashMap<>();
        for (Shop shop : shops) {
            by.put(shop.id(), new Glance());
        }
        // Today's stock at the shop's average cost and at the item's selling price.
        jdbc.sql("""
                        SELECT sb.branch_id, sum(round(sb.qty * sb.avg_cost_minor))::bigint AS at_cost,
                               sum(round(sb.qty * coalesce(p.sell_minor, 0)))::bigint AS at_price
                          FROM retail_stock_balances sb
                          JOIN retail_products p ON p.tenant_id = sb.tenant_id AND p.id = sb.product_id
                         GROUP BY sb.branch_id
                        """).query(rs -> {
            Glance g = by.get(rs.getObject("branch_id", UUID.class));
            if (g != null) {
                g.stockAtCost += rs.getLong("at_cost");
                g.stockAtPrice += rs.getLong("at_price");
            }
        });
        List<Object> args = new ArrayList<>();
        jdbc.sql("SELECT s.branch_id, sum(l.line_total_minor) AS sales, sum(l.line_cost_minor) AS cost FROM "
                        + SalesAnalysisRepository.NET_LINES + " WHERE s.tenant_id = " + TENANT
                        + " AND s.status = 'completed'" + during(sheets, "s.sale_date", args) + " GROUP BY s.branch_id")
                .params(args)
                .query(rs -> {
                    Glance g = by.get(rs.getObject("branch_id", UUID.class));
                    if (g != null) {
                        g.sales += rs.getLong("sales");
                        g.cost += rs.getLong("cost");
                    }
                });
        args = new ArrayList<>();
        sums(
                "SELECT u.branch_id, sum(u.cost_total_minor) AS amount FROM retail_usage_reports u"
                        + " WHERE u.tenant_id = " + TENANT + " AND NOT EXISTS (SELECT 1 FROM retail_usage_undos d"
                        + " WHERE d.tenant_id = u.tenant_id AND d.report_id = u.id)"
                        + during(sheets, "u.occurred_on", args) + " GROUP BY u.branch_id",
                args,
                by,
                (g, a) -> g.ownUse += a);
        args = new ArrayList<>();
        sums(
                "SELECT w.branch_id, sum(w.unpaid_minor - w.fee_minor) AS amount FROM retail_sale_writeoffs w"
                        + " WHERE w.tenant_id = " + TENANT + during(sheets, "w.written_off_on", args)
                        + " GROUP BY w.branch_id",
                args,
                by,
                (g, a) -> g.badDebts += a);
        cashBook(sheets, "retail_expenses", by, (g, a) -> g.expenses += a);
        cashBook(sheets, "retail_daily_savings", by, (g, a) -> g.savings += a);
        cashBook(sheets, "retail_cash_bankings", by, (g, a) -> g.banked += a);
        // Cash in hand at the end of the period, from the ledger's till of each shop (the seeded one and any it was
        // mapped to), as the cash book's daily summary reads it. Only for a copy that may carry it.
        if (sheets.costs() && sheets.to() != null) {
            for (Shop shop : shops) {
                long cash = 0;
                for (String till : methods.accountRefsEverUsed("cash", shop.id())) {
                    cash += ledger.balanceByBranch(till, sheets.to()).getOrDefault(shop.id(), 0L);
                }
                by.get(shop.id()).cash = cash;
            }
        }

        Glance all = new Glance();
        for (Shop shop : shops) {
            Glance g = by.get(shop.id());
            all.add(g);
            rows.row(cells(shop.name(), g, sheets.costs()));
        }
        rows.row(cells("All shops", all, sheets.costs()));
    }

    private static Object[] cells(String shop, Glance g, boolean costs) {
        return new Object[] {
            shop,
            g.stockAtCost,
            g.stockAtPrice,
            g.sales,
            g.cost,
            g.gross(),
            g.net(),
            g.expenses,
            g.savings,
            g.banked,
            costs ? g.cash : null
        };
    }

    /** {@code value} over {@code qty}, rounded to a whole number, or null when the quantity is zero. */
    static Long per(long value, BigDecimal qty) {
        return qty.signum() == 0
                ? null
                : BigDecimal.valueOf(value).divide(qty, 0, RoundingMode.HALF_UP).longValueExact();
    }
}
