package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.reporting.DataExportSection.ReadMe;
import com.rincoltech.bms.core.reporting.DataExportSheets;
import com.rincoltech.bms.core.reporting.DataExportSheets.Rows;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.retail.reports.CashOnHand;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillRepository.Group;
import com.rincoltech.bms.retail.reports.internal.ProfitDrillRepository.SalesCost;
import com.rincoltech.bms.retail.reports.internal.ShopBlocks.Block;
import com.rincoltech.bms.retail.reports.internal.ShopBlocks.Shop;
import java.sql.ResultSet;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import javax.sql.DataSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

// JUSTIFICATION-A3: issue #1272 asks for two combined sheets, kept out of RetailDataExport, which is already 1,400
// lines.
/**
 * The two sheets a shop owner opens first (issue #1272, ADR-202), after Read me: <b>Overview</b>, a row per item with a block
 * of columns per figure and the shops as columns in each, and <b>Shops at a glance</b>, a row per shop. Stock is what is there
 * today; everything else is of the copy's period.
 *
 * <p>The figures are the reports' own, never worked out a second way: sales, cost of goods and gross profit are the sale
 * lines net of returns of {@link SalesAnalysisRepository#NET_LINES}; own use, bad debts, expenses and so the net profit are
 * those of {@link ProfitDrillRepository} (ADR-194); the stock values follow {@link EvaluationRepository} (ADR-198), but keep a
 * closed shop's stock, which that report leaves out (ADR-041 amendment, issue #1582); the cash in hand is the cash summary's ({@link CashOnHand}).
 */
@Component
class RetailShopSheets {

    static final String OVERVIEW = "Overview";
    static final String SHOPS = "Shops at a glance";

    static final List<ReadMe> READ_ME = List.of(
            new ReadMe(
                    OVERVIEW,
                    "Everything about each item on one row: its prices, what is in stock today, and what was sold, bought,"
                            + " used or damaged in the period, with a column for each shop and a total. Quantities are in"
                            + " the item's own unit (the Unit column), as on Restocks. Bought is restocks and goods"
                            + " receipts, less those voided by the period's last day; a restock voided later still counts"
                            + " in its own period. Used or damaged leaves out reports that were undone. Gross profit is"
                            + " sales less cost of goods; Profit after damage also takes off what was used or damaged at"
                            + " cost, as Item by shop shows it.",
                    "Product code"),
            new ReadMe(
                    SHOPS,
                    "One row per shop: the value of its stock today, and its sales, profit, expenses, savings and banking"
                            + " in the period. Net profit is gross profit less own use and damage, bad debts and expenses.",
                    "Shop"));

    /** The day "every day" starts on, as the profit drill reads it (ADR-194). */
    private static final LocalDate EARLIEST = LocalDate.of(1900, 1, 1);

    /**
     * A row per item and shop that holds, sold, bought or used it, the items with none of these on one row with no shop. The
     * rules are Item by shop's (ADR-197 decision 2), so the two agree for the same days on everything but the stock of a
     * closed shop, which the owner's data copy keeps and Item by shop leaves out (ADR-041 amendment, issue #1582). Bought is
     * the {@code purchase} stock movements of the period (restocks and goods receipts alike), in the item's own unit, that no
     * void dated by the period's last day reversed; Used is the own use and damage reports that were not undone, whenever the undo, with their
     * cost. A zero balance is no figure, so a closed shop's column is still dropped when it holds nothing.
     */
    private static final String ITEMS = """
        WITH figures AS (
            SELECT sb.product_id, sb.branch_id, sb.qty AS stock, 0::numeric AS sold, 0::numeric AS bought,
                   0::numeric AS used, 0::bigint AS sales, 0::bigint AS cost, 0::bigint AS used_cost
              FROM retail_stock_balances sb
             WHERE sb.qty <> 0
            UNION ALL
            SELECT l.product_id, s.branch_id, 0, l.qty, 0, 0, l.line_total_minor, l.line_cost_minor, 0
              FROM %s
             WHERE s.status = 'completed' AND s.sale_date BETWEEN ? AND ?
            UNION ALL
            SELECT m.product_id, m.branch_id, 0, 0, m.qty, 0, 0, 0, 0
              FROM retail_stock_movements m
             WHERE m.kind = 'purchase' AND m.reverses_movement_id IS NULL AND m.business_date BETWEEN ? AND ?
               AND NOT EXISTS (SELECT 1 FROM retail_stock_movements v
                                WHERE v.tenant_id = m.tenant_id AND v.reverses_movement_id = m.id
                                  AND v.business_date <= ?)
            UNION ALL
            SELECT l.product_id, ur.branch_id, 0, 0, 0, l.qty, 0, 0, coalesce(l.line_cost_minor, 0)
              FROM retail_usage_reports ur
              JOIN retail_usage_lines l ON l.tenant_id = ur.tenant_id AND l.report_id = ur.id
             WHERE ur.occurred_on BETWEEN ? AND ?
               AND NOT EXISTS (SELECT 1 FROM retail_usage_undos d
                                WHERE d.tenant_id = ur.tenant_id AND d.report_id = ur.id)),
        totals AS (SELECT product_id, branch_id, sum(stock) AS stock, sum(sold) AS sold, sum(bought) AS bought,
                          sum(used) AS used, sum(sales)::bigint AS sales, sum(cost)::bigint AS cost,
                          sum(used_cost)::bigint AS used_cost
                     FROM figures GROUP BY product_id, branch_id)
        SELECT p.id, p.code, c.name AS category, p.description, u.name AS unit, p.cost_minor, p.sell_minor,
               t.branch_id, t.stock, t.sold, t.bought, t.used, t.sales, t.cost, t.used_cost
          FROM retail_products p
          LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
          LEFT JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id
          LEFT JOIN totals t ON t.product_id = p.id
         ORDER BY c.name, p.description, p.code, p.id
        """.formatted(SalesAnalysisRepository.NET_LINES);

    private final JdbcClient jdbc;
    private final JdbcTemplate streaming;
    private final ProfitDrillRepository profit;
    private final CashOnHand cash;

    RetailShopSheets(JdbcClient jdbc, DataSource dataSource, ProfitDrillRepository profit, CashOnHand cash) {
        this.jdbc = jdbc;
        this.streaming = new JdbcTemplate(dataSource);
        this.streaming.setFetchSize(RetailDataExport.FETCH);
        this.profit = profit;
        this.cash = cash;
    }

    void write(DataExportSheets sheets) {
        ShopBlocks shops = ShopBlocks.read(jdbc);
        LocalDate from = sheets.from() == null ? EARLIEST : sheets.from();
        overview(sheets, shops, from, sheets.to());
        sheets.checkpoint();
        glance(sheets, shops, from, sheets.to());
        sheets.checkpoint();
    }

    private static Long money(ResultSet rs, String column) throws java.sql.SQLException {
        return rs.getObject(column, Long.class);
    }

    private void overview(DataExportSheets sheets, ShopBlocks shops, LocalDate from, LocalDate to) {
        Set<String> costs = new HashSet<>(Set.of("unit_cost"));
        Block stock = shops.block("in_stock", "In stock today", Kind.QUANTITY);
        Block sold = shops.block("sold", "Sold", Kind.QUANTITY);
        Block bought = shops.block("bought", "Bought", Kind.QUANTITY);
        Block used = shops.block("used", "Used or damaged", Kind.QUANTITY);
        Block sales = shops.block("sales", "Sales", Kind.MONEY);
        Block cost = shops.block("cost_of_sales", "Cost of goods", Kind.MONEY).keysTo(costs);
        Block gross = shops.block("gross_profit", "Gross profit", Kind.MONEY).keysTo(costs);
        // ADR-197 decision 2: Item by shop's profit of an item is after the cost of what was used or damaged.
        Block usedCost = shops.block("used_at_cost", "Used or damaged at cost", Kind.MONEY)
                .keysTo(costs);
        Block afterDamage = shops.block("profit_after_damage", "Profit after damage", Kind.MONEY)
                .keysTo(costs);
        List<Column> columns = new ArrayList<>(List.of(
                new Column("product_code", "Product code", Kind.TEXT),
                new Column("category", "Category", Kind.TEXT),
                new Column("product", "Product", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT),
                new Column("unit_cost", "Buying price", Kind.MONEY),
                new Column("selling_price", "Selling price", Kind.MONEY)));
        columns.addAll(ShopBlocks.columns(stock, sold, bought, used, sales, cost, gross, usedCost, afterDamage));
        Rows rows = sheets.table("overview", OVERVIEW, columns, Set.of(), costs);

        // The rows of an item come together, so one item is held at a time.
        List<Object> item = new ArrayList<>();
        UUID[] current = {null};
        Runnable finish = () -> {
            if (current[0] == null) {
                return;
            }
            for (Block b : List.of(stock, sold, bought, used, sales, cost, gross, usedCost, afterDamage)) {
                b.to(item);
            }
            rows.row(item.toArray());
            item.clear();
        };
        streaming.query(
                ITEMS,
                (RowCallbackHandler) rs -> {
                    UUID id = rs.getObject("id", UUID.class);
                    if (!id.equals(current[0])) {
                        finish.run();
                        current[0] = id;
                        item.add(rs.getString("code"));
                        item.add(rs.getString("category"));
                        item.add(rs.getString("description"));
                        item.add(rs.getString("unit"));
                        item.add(money(rs, "cost_minor"));
                        item.add(money(rs, "sell_minor"));
                    }
                    UUID shop = rs.getObject("branch_id", UUID.class);
                    if (shop == null) {
                        return;
                    }
                    stock.add(shop, rs.getBigDecimal("stock"));
                    sold.add(shop, rs.getBigDecimal("sold"));
                    bought.add(shop, rs.getBigDecimal("bought"));
                    used.add(shop, rs.getBigDecimal("used"));
                    sales.add(shop, money(rs, "sales"));
                    cost.add(shop, money(rs, "cost"));
                    gross.add(shop, rs.getLong("sales") - rs.getLong("cost"));
                    usedCost.add(shop, money(rs, "used_cost"));
                    afterDamage.add(shop, rs.getLong("sales") - rs.getLong("cost") - rs.getLong("used_cost"));
                },
                from,
                to,
                from,
                to,
                to,
                from,
                to);
        finish.run();
    }

    /** The money of a shop, or of every shop added up, in the order of the columns. */
    private record Glance(
            long atCost,
            long atPrice,
            long sales,
            long cost,
            long ownUse,
            long badDebts,
            long expenses,
            long savings,
            long banked,
            long cash) {

        static final Glance NONE = new Glance(0, 0, 0, 0, 0, 0, 0, 0, 0, 0);

        Glance plus(Glance o) {
            return new Glance(
                    atCost + o.atCost,
                    atPrice + o.atPrice,
                    sales + o.sales,
                    cost + o.cost,
                    ownUse + o.ownUse,
                    badDebts + o.badDebts,
                    expenses + o.expenses,
                    savings + o.savings,
                    banked + o.banked,
                    cash + o.cash);
        }

        Object[] cells(String shop) {
            long gross = sales - cost;
            return new Object[] {
                shop,
                atCost,
                atPrice,
                sales,
                cost,
                gross,
                ownUse,
                badDebts,
                expenses,
                gross - ownUse - badDebts - expenses,
                savings,
                banked,
                cash
            };
        }
    }

    private void glance(DataExportSheets sheets, ShopBlocks shops, LocalDate from, LocalDate to) {
        Rows rows = sheets.table(
                "shops_at_a_glance",
                SHOPS,
                List.of(
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("stock_at_cost", "Stock today at buying price", Kind.MONEY),
                        new Column("stock_at_price", "Stock today at selling price", Kind.MONEY),
                        new Column("sales", "Sales", Kind.MONEY),
                        new Column("cost_of_sales", "Cost of goods", Kind.MONEY),
                        new Column("gross_profit", "Gross profit", Kind.MONEY),
                        new Column("own_use", "Own use and damage", Kind.MONEY),
                        new Column("bad_debts", "Bad debts", Kind.MONEY),
                        new Column("expenses", "Expenses", Kind.MONEY),
                        new Column("net_profit", "Net profit", Kind.MONEY),
                        new Column("savings", "Savings set aside", Kind.MONEY),
                        new Column("banked", "Banked", Kind.MONEY),
                        new Column("cash_in_hand", "Cash in hand at the end", Kind.MONEY)),
                Set.of(),
                Set.of(
                        "stock_at_cost",
                        "cost_of_sales",
                        "gross_profit",
                        "own_use",
                        "net_profit",
                        // ADR-022 decision 13: savings and the cash in hand are for people who may see profit.
                        "savings",
                        "cash_in_hand"));
        Glance all = Glance.NONE;
        int written = 0;
        for (Shop shop : shops.shops()) {
            Glance g = glance(shop.id(), from, to);
            if (!shop.open() && g.equals(Glance.NONE)) {
                continue;
            }
            rows.row(g.cells(shop.name()));
            all = all.plus(g);
            written++;
        }
        if (written > 1) {
            rows.total(all.cells("All shops"));
        }
    }

    private Glance glance(UUID shop, LocalDate from, LocalDate to) {
        long[] stock = jdbc.sql("""
                        SELECT coalesce(sum(round(b.qty * b.avg_cost_minor)), 0)::bigint AS at_cost,
                               coalesce(sum(round(b.qty * p.sell_minor)), 0)::bigint AS at_price
                          FROM retail_stock_balances b
                          JOIN retail_products p ON p.tenant_id = b.tenant_id AND p.id = b.product_id
                         WHERE b.qty > 0 AND b.branch_id = ?
                        """)
                .param(shop)
                .query((rs, n) -> new long[] {rs.getLong("at_cost"), rs.getLong("at_price")})
                .single();
        List<UUID> one = List.of(shop);
        var sold = profit.sales(Group.YEAR, one, from, to).values();
        return new Glance(
                stock[0],
                stock[1],
                sold.stream().mapToLong(SalesCost::sales).sum(),
                sold.stream().mapToLong(SalesCost::cost).sum(),
                sum(profit.ownUse(Group.YEAR, one, from, to)),
                sum(profit.badDebts(Group.YEAR, one, from, to)),
                sum(profit.expenses(Group.YEAR, one, from, to)),
                recorded("retail_daily_savings", shop, from, to),
                recorded("retail_cash_bankings", shop, from, to),
                cash.at(shop, to));
    }

    private static long sum(Map<LocalDate, Long> amounts) {
        return amounts.values().stream().mapToLong(Long::longValue).sum();
    }

    /** The amounts of a cash book table in the period, voided ones left out; {@code table} is one of the two names above. */
    private long recorded(String table, UUID shop, LocalDate from, LocalDate to) {
        return jdbc.sql("SELECT coalesce(sum(amount_minor), 0)::bigint FROM " + table
                        + " WHERE branch_id = ? AND voided_at IS NULL AND business_date BETWEEN ? AND ?")
                .params(shop, from, to)
                .query(Long.class)
                .single();
    }
}
