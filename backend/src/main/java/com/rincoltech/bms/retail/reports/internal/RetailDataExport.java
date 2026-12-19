package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.reporting.DataExportSection;
import com.rincoltech.bms.core.reporting.DataExportSheets;
import com.rincoltech.bms.core.reporting.DataExportSheets.DatedRows;
import com.rincoltech.bms.core.reporting.DataExportSheets.Rows;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import javax.sql.DataSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowCallbackHandler;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * The retail sheets of "Download my data" (issue #334 step 1, ADR-074), laid out like the spreadsheet a shop kept before
 * BMS: Products, Suppliers, Customers, Credit buyers with what each owes, Stock balances, then the dated tables in date
 * order: Sales and Sale lines, Sale payments, Account payments, Returns, Restocks (with the branch or branches each line was
 * stocked into, and the quantity of each when it was split), Goods receipts, the supplier bills, payments and credits, Own
 * use and damaged, Transfers, Stocktakes, Stock movements and the Cash book, then the Price lists. Every branch; a row a
 * person voided or reversed stays, with its status and when.
 *
 * <p>The forensic audit of issue #1246 (ADR-191) added who did it, from the import record when the person is not a user of
 * the business (an imported history row keeps the old system's user in {@code retail_import_refs.source_user}); a blank
 * time instead of midnight for an imported row that carries only its day; the stock movements, so the opening balances
 * plus every movement explain each stock balance; and cost and profit, named in {@link #COSTS}, which the sheets keep only
 * in a copy made for someone who sees buying prices ({@link #costPermission}). Read in the run's snapshot, so the sheets
 * agree with each other.
 *
 * <p>Issue #1272 (ADR-202) made the shop's layout the default: the combined sheets of {@link RetailDataOverview} come first,
 * every sheet that spans shops (Restocks, Stock balances, Own use and damaged, Transfers) has a column per shop and a Total
 * column instead of a Branch column, and the dated sheets hold the period the copy was asked for ({@link #followsPeriod}).
 */
@Component
class RetailDataExport implements DataExportSection {

    private static final Column BRANCH = new Column("branch", "Branch", Kind.TEXT);
    private static final Column CODE = new Column("product_code", "Product code", Kind.TEXT);
    private static final Column PRODUCT = new Column("product", "Product", Kind.TEXT);
    private static final Column QUANTITY = new Column("quantity", "Quantity", Kind.QUANTITY);
    private static final Column CATEGORY = new Column("category", "Category", Kind.TEXT);
    private static final Column STATUS = new Column("status", "Status", Kind.TEXT);
    private static final Column VOIDED_ON = new Column("voided_on", "Voided on", Kind.DATE);
    private static final Column VOID_REASON = new Column("void_reason", "Void reason", Kind.TEXT);
    private static final Column RECORDED_BY = new Column("recorded_by", "Recorded by", Kind.TEXT);
    private static final Column UNIT_COST = new Column("unit_cost", "Unit cost", Kind.MONEY);
    private static final Column VALUE_AT_COST = new Column("value_at_cost", "Value at cost", Kind.MONEY);

    /**
     * The columns left out of the weekly copy sent by email (ADR-074 decision 6): a customer's or supplier's phone, email or
     * other contact. They stay in the copy downloaded after signing in.
     */
    private static final Set<String> PERSONAL = Set.of("contact");

    /**
     * The cost and profit columns (ADR-191): kept only in a copy made for someone who holds {@link #COST_READ} in every
     * branch, and in the weekly email only when the Owner asked for them.
     */
    static final Set<String> COSTS =
            Set.of("unit_cost", "line_cost", "line_profit", "cost", "profit", "average_cost", "value_at_cost");

    /** The permission that shows buying prices and profit in the app. */
    static final String COST_READ = "retail.profit.read";

    /** What a credit sale still owes: its unpaid total and a delivery fee left on the account (the credit pages' rule). */
    private static final String OWED = "(s.total_minor - s.paid_minor + coalesce((SELECT o.delivery_fee_minor"
            + " FROM retail_customer_orders o WHERE o.tenant_id = s.tenant_id AND o.sale_id = s.id"
            + " AND o.fee_method = 'account' AND o.fee_paid_at IS NULL), 0))";

    /**
     * The old system's user of each imported record of the given kinds: {@code retail_import_refs} keeps the source row's
     * user as entered, which is not a staff account, so a history row whose maker is not a user of the business still says
     * who did it. One name per record (a record made from several rows takes the first). Each kind is written into the
     * SQL, so only a plain kind name ({@code retail.sale}) is taken, and at least one is required: an unfiltered read would
     * aggregate the whole of {@code retail_import_refs}.
     */
    static String importedBy(String... targetTypes) {
        if (targetTypes.length == 0) {
            throw new IllegalArgumentException("name at least one import target type");
        }
        for (String t : targetTypes) {
            if (t == null || !t.matches("[a-z_]+(\\.[a-z_]+)+")) {
                throw new IllegalArgumentException("not an import target type: " + t);
            }
        }
        String types = String.join(
                ", ",
                java.util.Arrays.stream(targetTypes).map(t -> "'" + t + "'").toList());
        return "(SELECT target_id, min(source_user) AS source_user FROM retail_import_refs"
                + " WHERE source_user IS NOT NULL AND target_type IN (" + types + ")"
                + " GROUP BY target_id)";
    }

    /**
     * The rows of the Restocks sheet: a row per branch of each line (ADR-192), with the quantity that went into that
     * branch and its share of the line's amount (the line total split by quantity, whole shillings, the remainder on the first branch, so
     * the rows of a line add up to it). The branches come from the line's purchase movements, read by their purchase
     * ({@code source_id}) as well as their line, so the {@code retail_stock_movements_source} index finds them; by the line
     * alone it scanned every purchase movement of the business once per line ({@code RetailDataExportPlanIT}). A voided
     * restock keeps its rows, marked with the void (issue #1246). The sheet folds the rows of a line into one, with a column
     * per shop (ADR-202).
     */
    static final String RESTOCKS = """
        SELECT pu.purchased_on, pu.purchase_no, b.name AS branch, x.branch_id, l.id AS line_id, sup.name AS supplier,
               pu.payment_method, l.line_no, p.code, p.description, c.name AS category,
               coalesce(round(x.qty / coalesce(l.unit_factor, 1), 3), l.unit_qty_total, l.qty_total) AS qty,
               coalesce(l.unit_cost_minor, l.cost_minor) AS cost, l.sell_minor,
               (CASE WHEN x.qty IS NULL OR l.qty_total = 0 THEN l.line_total_minor
                    ELSE floor(l.line_total_minor * x.qty / NULLIF(l.qty_total, 0))::bigint
                         + CASE WHEN row_number() OVER (PARTITION BY l.id ORDER BY b.code, b.id) = 1
                                THEN l.line_total_minor
                                     - sum(floor(l.line_total_minor * x.qty / NULLIF(l.qty_total, 0))::bigint)
                                           OVER (PARTITION BY l.id)
                                ELSE 0 END END)::bigint AS amount,
               v.voided_on, v.reason AS void_reason, coalesce(u.full_name, r.source_user) AS recorded_by
          FROM retail_purchase_lines l
          JOIN retail_purchases pu ON pu.tenant_id = l.tenant_id AND pu.id = l.purchase_id
          JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
          LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
          LEFT JOIN LATERAL (SELECT m.branch_id, sum(m.qty) AS qty
                               FROM retail_stock_movements m
                              WHERE m.tenant_id = l.tenant_id AND m.source_type = 'retail.purchase'
                                AND m.source_id = l.purchase_id AND m.kind = 'purchase' AND m.source_line_id = l.id
                              GROUP BY m.branch_id) x ON true
          LEFT JOIN branches b ON b.tenant_id = l.tenant_id AND b.id = x.branch_id
          LEFT JOIN retail_suppliers sup ON sup.tenant_id = pu.tenant_id AND sup.id = pu.supplier_id
          LEFT JOIN retail_purchase_voids v ON v.tenant_id = pu.tenant_id AND v.purchase_id = pu.id
          LEFT JOIN users u ON u.tenant_id = pu.tenant_id AND u.id = pu.created_by
          LEFT JOIN (SELECT target_id, min(source_user) AS source_user FROM retail_import_refs
                      WHERE target_type = 'retail.purchase' AND source_user IS NOT NULL
                      GROUP BY target_id) r ON r.target_id = pu.id
         ORDER BY pu.purchased_on, pu.created_at, pu.id, l.line_no, b.code, b.id
        """;

    // JUSTIFICATION-A3: the movements SQL moved out of the method unchanged, so the import ref reads are filtered by
    // kind.
    /**
     * The Stock movements sheet; the two {@code %s} are the import record reads of the movement itself and of the document
     * it came from ({@link #importedBy}). An imported opening balance ({@code legacy_balance}) has no time: the importer
     * dates it one second before the earliest history, or at the run when there is none ({@code openingInstant}), neither a
     * business moment (review of #1250). Other imported movements carry the source's own moment, or its day at midnight.
     */
    static final String MOVEMENTS = """
        SELECT coalesce(m.business_date, (m.occurred_at AT TIME ZONE CAST(? AS text))::date) AS d,
               CASE WHEN m.historical AND m.kind = 'legacy_balance' THEN NULL ELSE m.occurred_at END AS occurred_at,
               m.historical, b.name AS branch, p.code, p.description, m.kind, m.qty, m.unit_cost_minor,
               round(m.qty * m.unit_cost_minor)::bigint AS value_at_cost, m.source_type,
               coalesce(s.sale_no, pu.purchase_no, gr.receipt_no, sr.credit_note_no) AS document_no, m.note,
               coalesce(u.full_name, su.full_name, r.source_user, rs.source_user) AS recorded_by
          FROM retail_stock_movements m
          JOIN branches b ON b.tenant_id = m.tenant_id AND b.id = m.branch_id
          JOIN retail_products p ON p.tenant_id = m.tenant_id AND p.id = m.product_id
          LEFT JOIN retail_sales s ON m.source_type = 'retail.sale' AND s.tenant_id = m.tenant_id
                                  AND s.id = m.source_id
          LEFT JOIN retail_purchases pu ON m.source_type IN ('retail.purchase', 'retail.purchase_void')
                                       AND pu.tenant_id = m.tenant_id AND pu.id = m.source_id
          LEFT JOIN retail_goods_receipts gr ON m.source_type = 'retail.goods_receipt'
                                            AND gr.tenant_id = m.tenant_id AND gr.id = m.source_id
          LEFT JOIN retail_sale_returns sr ON m.source_type = 'retail.sale_return' AND sr.tenant_id = m.tenant_id
                                          AND sr.id = m.source_id
          LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.recorded_by
          LEFT JOIN users su ON su.tenant_id = s.tenant_id AND su.id = s.created_by
          LEFT JOIN %s r ON r.target_id = m.id
          LEFT JOIN %s rs ON rs.target_id = m.source_id
         ORDER BY d, m.occurred_at, m.id
        """;

    /** Rows fetched from the server at a time: a table of any length is never held whole (ADR-038). */
    static final int FETCH = 2000;

    private final JdbcClient jdbc;
    private final JdbcTemplate streaming;
    private final RetailDataOverview overview;

    RetailDataExport(JdbcClient jdbc, DataSource dataSource, RetailDataOverview overview) {
        this.jdbc = jdbc;
        this.overview = overview;
        // Joins the run's snapshot transaction like any read; the fetch size makes the driver hand rows over in blocks.
        this.streaming = new JdbcTemplate(dataSource);
        this.streaming.setFetchSize(FETCH);
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public int order() {
        return 100;
    }

    @Override
    public String costPermission() {
        return COST_READ;
    }

    @Override
    public boolean dropEmptyColumns() {
        return true;
    }

    @Override
    public boolean followsPeriod() {
        return true;
    }

    @Override
    public List<ReadMe> summaryReadMe() {
        return RetailDataOverview.readMe();
    }

    @Override
    public void writeSummary(DataExportSheets sheets) {
        overview.write(sheets);
    }

    @Override
    public List<ReadMe> readMe() {
        return List.of(
                new ReadMe("Products", "Every item with its category, unit and prices.", "Product code"),
                new ReadMe("Suppliers", "Who the shop buys from.", "Name"),
                new ReadMe("Customers", "Named buyers and their credit terms.", "Name"),
                new ReadMe("Credit buyers", "What each credit buyer still owes.", "Name"),
                new ReadMe(
                        "Stock balances",
                        "Stock today, one row per item with a column per shop and a Total, the reorder level for every"
                                + " shop and, for those who may see buying prices, the average cost and the value at cost.",
                        "Product code"),
                new ReadMe("Sales", "One row per sale: total, paid, who sold it and its status.", "Sale no"),
                new ReadMe(
                        "Sale lines",
                        "One row per item sold, with the sale's date, time, branch, payment and seller, so a pivot needs"
                                + " no lookups.",
                        "Sale no, Product code"),
                new ReadMe("Sale payments", "Payments received on credit sales.", "Sale no"),
                new ReadMe("Account payments", "Payments received on customer accounts.", "Receipt no"),
                new ReadMe("Returns", "Goods brought back by buyers, a row per item of each credit note.", "Sale no"),
                new ReadMe(
                        "Restocks",
                        "Stock bought, a row per line with the quantity each shop got in its own column and a Total, in"
                                + " the unit bought. A voided restock stays, marked Voided.",
                        "Restock no, Product code"),
                new ReadMe("Goods receipts", "Deliveries received against purchase orders.", "Receipt no"),
                new ReadMe("Supplier bills", "Suppliers' invoices and what is matched to goods.", "Bill no"),
                new ReadMe("Supplier payments", "Money paid to suppliers.", "Payment no"),
                new ReadMe("Supplier credits", "Credit notes from suppliers.", "Credit no, Bill no"),
                new ReadMe(
                        "Own use and damaged",
                        "Stock that left without a sale, a row per line with the quantity in its shop's column and a"
                                + " Total.",
                        "Product code"),
                new ReadMe(
                        "Transfers",
                        "Goods moved between shops: a column per shop with what it sent (minus) and received (plus); the"
                                + " Total is what has not arrived yet.",
                        "Product code"),
                new ReadMe("Stocktakes", "Stock counts: expected, counted and the difference booked.", "Product code"),
                new ReadMe(
                        "Stock movements",
                        "Every change to stock in the period. With All time, for each branch and item the quantities add"
                                + " up to Stock balances.",
                        "Branch, Product code, Document no"),
                new ReadMe(
                        "Cash book",
                        "Savings, banking, withdrawals, expenses and advances, with In or out, a signed amount and a"
                                + " running balance per branch. Sales are not in it.",
                        "Branch, Category, Item"),
                new ReadMe("Price lists", "The prices of each price list.", "Price list, Product code"));
    }

    @Override
    public void write(DataExportSheets sheets) {
        products(sheets);
        suppliers(sheets);
        customers(sheets);
        creditBuyers(sheets);
        stock(sheets);
        sheets.checkpoint();
        sales(sheets);
        saleLines(sheets);
        salePayments(sheets);
        accountPayments(sheets);
        returns(sheets);
        sheets.checkpoint();
        restocks(sheets);
        receipts(sheets);
        supplierBills(sheets);
        supplierPayments(sheets);
        supplierCredits(sheets);
        sheets.checkpoint();
        usage(sheets);
        transfers(sheets);
        stocktakes(sheets);
        movements(sheets);
        sheets.checkpoint();
        cashBook(sheets);
        priceLists(sheets);
    }

    private interface Row {
        void write(ResultSet rs) throws SQLException;
    }

    /** Writes each row as the server returns it, {@link #FETCH} at a time; nothing is collected. */
    private void each(String sql, Row row, Object... args) {
        streaming.query(sql, (RowCallbackHandler) row::write, args);
    }

    private long count(String sql, Object... args) {
        return jdbc.sql(sql).params(args).query(Long.class).single();
    }

    private static String yesNo(boolean b) {
        return b ? "Yes" : "No";
    }

    private static Long money(ResultSet rs, String column) throws SQLException {
        return rs.getObject(column, Long.class);
    }

    /** A difference of two stored amounts (a profit), or null when either is missing. */
    private static Long less(ResultSet rs, String column, String minus) throws SQLException {
        Long a = money(rs, column);
        Long b = money(rs, minus);
        return a == null || b == null ? null : a - b;
    }

    private static LocalDate day(ResultSet rs, String column) throws SQLException {
        return rs.getObject(column, LocalDate.class);
    }

    /**
     * The time of a moment in the business's time zone, or null when it is not known: an imported history row that carries
     * only its day was stored at midnight, and a midnight printed as 00:00 would look like a real time (issue #1246).
     */
    static LocalTime clock(DataExportSheets sheets, Timestamp at, boolean historical) {
        if (at == null
                || (historical
                        && at.toInstant().atZone(sheets.zone()).toLocalTime().equals(LocalTime.MIDNIGHT))) {
            return null;
        }
        return sheets.time(at);
    }

    /** The plain words of a stored code: the ones a shop sees in the app, else the code with its underscores as spaces. */
    static String plain(String code) {
        if (code == null) {
            return null;
        }
        String known = WORDS.get(code);
        if (known != null) {
            return known;
        }
        String words = code.replace('_', ' ').trim();
        return words.isEmpty() ? words : words.substring(0, 1).toUpperCase(Locale.ROOT) + words.substring(1);
    }

    private static final Map<String, String> WORDS = Map.ofEntries(
            Map.entry("completed", "Completed"),
            Map.entry("voided", "Voided"),
            Map.entry("posted", "Posted"),
            Map.entry("reversed", "Reversed"),
            Map.entry("cash", "Cash"),
            Map.entry("mobile_money", "Mobile money"),
            Map.entry("bank", "Bank"),
            Map.entry("credit", "On credit"),
            Map.entry("account", "From the account"),
            Map.entry("restock", "Back on the shelf"),
            Map.entry("write_off", "Written off"),
            Map.entry("used", "Own use"),
            Map.entry("damaged", "Damaged"),
            Map.entry("in_transit", "On the way"),
            Map.entry("committed", "Done"),
            Map.entry("draft", "Being counted"));

    /** A stock movement's kind in the words of the stock pages. */
    static String movement(String kind) {
        return switch (kind) {
            case "opening" -> "Opening stock";
            case "legacy_balance" -> "Opening balance (imported)";
            case "purchase" -> "Restock";
            case "sale" -> "Sale";
            case "usage" -> "Own use";
            case "damage" -> "Damaged";
            case "adjustment" -> "Adjustment";
            case "return" -> "Returned by a buyer";
            case "transfer_out" -> "Sent to another branch";
            case "transfer_in" -> "Received from another branch";
            case "return_to_supplier" -> "Returned to the supplier";
            default -> plain(kind);
        };
    }

    /** What a stock movement came from, in plain words. */
    static String source(String sourceType) {
        if (sourceType == null) {
            return null;
        }
        if (sourceType.startsWith("retail.transfer")) {
            return "Transfer";
        }
        return switch (sourceType) {
            case "retail.sale" -> "Sale";
            case "retail.purchase" -> "Restock";
            case "retail.purchase_void" -> "Restock voided";
            case "retail.goods_receipt" -> "Goods receipt";
            case "retail.usage" -> "Own use or damage report";
            case "retail.usage_undo" -> "Own use or damage undone";
            case "retail.stocktake" -> "Stocktake";
            case "retail.stock" -> "Stock correction";
            case "retail.sale_return" -> "Return";
            case "retail.supplier_credit", "retail.supplier_credit_void" -> "Supplier credit";
            case "retail.import" -> "Import";
            default -> plain(sourceType.startsWith("retail.") ? sourceType.substring("retail.".length()) : sourceType);
        };
    }

    // ---- lists -------------------------------------------------------------------------------------

    private void products(DataExportSheets sheets) {
        Rows rows = sheets.table(
                "products",
                "Products",
                List.of(
                        CODE,
                        PRODUCT,
                        new Column("category", "Category", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("size", "Size", Kind.TEXT),
                        new Column("colour", "Colour", Kind.TEXT),
                        new Column("cost_price", "Buying price", Kind.MONEY),
                        new Column("selling_price", "Selling price", Kind.MONEY),
                        new Column("active", "Active", Kind.TEXT),
                        new Column("added_on", "Added on", Kind.DATE)));
        each(
                """
                SELECT p.code, p.description, c.name AS category, u.name AS unit, p.variant_size, p.variant_colour,
                       p.cost_minor, p.sell_minor, p.active, p.created_at
                  FROM retail_products p
                  LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
                  LEFT JOIN retail_units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id
                 ORDER BY p.code, p.id
                """,
                rs -> rows.row(
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getString("category"),
                        rs.getString("unit"),
                        rs.getString("variant_size"),
                        rs.getString("variant_colour"),
                        money(rs, "cost_minor"),
                        money(rs, "sell_minor"),
                        yesNo(rs.getBoolean("active")),
                        sheets.date(rs.getTimestamp("created_at"))));
    }

    private void suppliers(DataExportSheets sheets) {
        Rows rows = sheets.table(
                "suppliers",
                "Suppliers",
                List.of(
                        new Column("name", "Name", Kind.TEXT),
                        new Column("contact", "Contact", Kind.TEXT),
                        new Column("active", "Active", Kind.TEXT),
                        new Column("added_on", "Added on", Kind.DATE)),
                PERSONAL);
        each(
                "SELECT name, contact, active, created_at FROM retail_suppliers ORDER BY name, id",
                rs -> rows.row(
                        rs.getString("name"),
                        rs.getString("contact"),
                        yesNo(rs.getBoolean("active")),
                        sheets.date(rs.getTimestamp("created_at"))));
    }

    private void customers(DataExportSheets sheets) {
        Rows rows = sheets.table(
                "customers",
                "Customers",
                List.of(
                        new Column("name", "Name", Kind.TEXT),
                        new Column("contact", "Contact", Kind.TEXT),
                        new Column("group", "Group", Kind.TEXT),
                        new Column("credit_limit", "Credit limit", Kind.MONEY),
                        new Column("terms_days", "Days to pay", Kind.COUNT),
                        new Column("added_on", "Added on", Kind.DATE)),
                PERSONAL);
        each(
                """
                SELECT c.name, c.contact, g.name AS group_name, c.credit_limit_minor, c.terms_days, c.created_at
                  FROM retail_customers c
                  LEFT JOIN retail_customer_groups g ON g.tenant_id = c.tenant_id AND g.id = c.customer_group_id
                 ORDER BY c.name, c.id
                """,
                rs -> rows.row(
                        rs.getString("name"),
                        rs.getString("contact"),
                        rs.getString("group_name"),
                        money(rs, "credit_limit_minor"),
                        rs.getObject("terms_days", Integer.class),
                        sheets.date(rs.getTimestamp("created_at"))));
    }

    private void creditBuyers(DataExportSheets sheets) {
        Rows rows = sheets.table(
                "credit_buyers",
                "Credit buyers",
                List.of(
                        new Column("name", "Name", Kind.TEXT),
                        new Column("contact", "Contact", Kind.TEXT),
                        new Column("open_sales", "Unpaid credit sales", Kind.COUNT),
                        new Column("owed", "Owed", Kind.MONEY),
                        new Column("oldest_due", "Oldest due date", Kind.DATE),
                        new Column("credit_limit", "Credit limit", Kind.MONEY)),
                PERSONAL);
        each(
                "SELECT c.name, c.contact, count(s.id) AS open_sales, coalesce(sum(" + OWED + "), 0) AS owed,"
                        + " min(s.due_date) AS oldest_due, c.credit_limit_minor"
                        + " FROM retail_customers c"
                        + " LEFT JOIN retail_sales s ON s.tenant_id = c.tenant_id AND s.customer_id = c.id"
                        + " AND s.payment_method = 'credit' AND s.status = 'completed' AND " + OWED + " > 0"
                        + " GROUP BY c.id, c.name, c.contact, c.credit_limit_minor"
                        + " ORDER BY owed DESC, c.name, c.id",
                rs -> rows.row(
                        rs.getString("name"),
                        rs.getString("contact"),
                        rs.getLong("open_sales"),
                        rs.getLong("owed"),
                        day(rs, "oldest_due"),
                        money(rs, "credit_limit_minor")));
    }

    /**
     * Stock today, one row per item any shop has held (ADR-202): a column per shop with its balance and a Total, the
     * quantity kept for orders in every shop, the reorder level that applies to every shop, and, at cost, the average cost
     * of the item over the shops (the value over the quantity) and the value the app's stock reports use (each shop's
     * quantity times its average cost, added up). Each level is a scalar read of one row, so a balance is one row whatever
     * {@code retail_stock_minimums} holds (review of #1250). The rows of an item come together, so the row is written when
     * the next item starts.
     */
    private void stock(DataExportSheets sheets) {
        List<RetailDataOverview.Shop> shops = overview.shops();
        Map<UUID, Integer> at = RetailDataOverview.index(shops);
        List<Column> columns = new ArrayList<>(List.of(CODE, PRODUCT, new Column("category", "Category", Kind.TEXT)));
        columns.addAll(RetailDataOverview.perShop(shops, "quantity", "", Kind.QUANTITY));
        columns.addAll(List.of(
                new Column("reserved", "Kept for orders", Kind.QUANTITY),
                new Column("reorder_level", "Reorder level", Kind.QUANTITY),
                new Column("average_cost", "Average cost", Kind.MONEY),
                VALUE_AT_COST));
        Rows rows = sheets.table("stock_balances", "Stock balances", columns, Set.of(), COSTS);
        ShopRow[] open = {null};
        long[] value = {0};
        BigDecimal[] reserved = {BigDecimal.ZERO};
        each("""
                SELECT sb.product_id, sb.branch_id, p.code, p.description, c.name AS category, sb.qty,
                       coalesce(sb.reserved_qty, 0) AS reserved_qty,
                       (SELECT ma.min_qty FROM retail_stock_minimums ma
                         WHERE ma.tenant_id = sb.tenant_id AND ma.product_id = sb.product_id
                           AND ma.branch_id IS NULL
                         LIMIT 1) AS reorder_level,
                       coalesce(round(sb.qty * sb.avg_cost_minor)::bigint, 0) AS value_at_cost
                  FROM retail_stock_balances sb
                  JOIN retail_products p ON p.tenant_id = sb.tenant_id AND p.id = sb.product_id
                  LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
                 ORDER BY p.code, p.id, sb.branch_id
                """, rs -> {
            UUID product = rs.getObject("product_id", UUID.class);
            if (open[0] == null || !open[0].key.equals(product)) {
                writeStock(rows, open[0], reserved[0], value[0]);
                open[0] = new ShopRow(
                        product,
                        null,
                        new Object[] {rs.getString("code"), rs.getString("description"), rs.getString("category")},
                        shops.size(),
                        new Object[] {null, rs.getBigDecimal("reorder_level"), null, null});
                value[0] = 0;
                reserved[0] = BigDecimal.ZERO;
            }
            open[0].add(at.get(rs.getObject("branch_id", UUID.class)), rs.getBigDecimal("qty"));
            reserved[0] = reserved[0].add(rs.getBigDecimal("reserved_qty"));
            value[0] += rs.getLong("value_at_cost");
        });
        writeStock(rows, open[0], reserved[0], value[0]);
    }

    private static void writeStock(Rows rows, ShopRow row, BigDecimal reserved, long value) {
        if (row == null) {
            return;
        }
        row.tail[0] = reserved;
        row.tail[2] = RetailDataOverview.per(value, row.total());
        row.tail[3] = value;
        rows.row(row.cells());
    }

    /**
     * One row of a sheet with a column per shop and a Total (ADR-202): the cells before the shops, a quantity per shop
     * (zero where the shop has none, so a pivot or a sum needs no blanks), the Total, then the cells after. A quantity with
     * no shop counts in the Total only.
     */
    static final class ShopRow {
        final Object key;
        final LocalDate date;
        final Object[] head;
        final BigDecimal[] quantities;
        final Object[] tail;
        private BigDecimal unplaced = BigDecimal.ZERO;

        ShopRow(Object key, LocalDate date, Object[] head, int shops, Object[] tail) {
            this.key = key;
            this.date = date;
            this.head = head;
            this.quantities = new BigDecimal[shops];
            java.util.Arrays.fill(quantities, BigDecimal.ZERO);
            this.tail = tail;
        }

        void add(Integer shop, BigDecimal qty) {
            if (qty == null) {
                return;
            }
            if (shop == null) {
                unplaced = unplaced.add(qty);
            } else {
                quantities[shop] = quantities[shop].add(qty);
            }
        }

        BigDecimal total() {
            BigDecimal t = unplaced;
            for (BigDecimal q : quantities) {
                t = t.add(q);
            }
            return t;
        }

        Object[] cells() {
            Object[] out = new Object[head.length + quantities.length + 1 + tail.length];
            System.arraycopy(head, 0, out, 0, head.length);
            System.arraycopy(quantities, 0, out, head.length, quantities.length);
            out[head.length + quantities.length] = total();
            System.arraycopy(tail, 0, out, head.length + quantities.length + 1, tail.length);
            return out;
        }
    }

    // ---- sales -------------------------------------------------------------------------------------

    /**
     * One row per sale. Its time is when it was made ({@code occurred_at}, which an offline sale carries from the phone),
     * else when it was recorded. The importer records an imported sale at the source's {@code sold_at} ({@code
     * JdbcSaleHistory.importSale}), never when the run happened, so its {@code created_at} is its business moment, and a sale
     * whose source gave only a day is at midnight, which {@link #clock} leaves blank. Sold by is the user who made it, else
     * the old system's user of an imported sale.
     */
    private void sales(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "sales",
                "Sales",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("time", "Time", Kind.TIME),
                        new Column("sale_no", "Sale no", Kind.TEXT),
                        BRANCH,
                        new Column("payment", "Payment", Kind.TEXT),
                        new Column("buyer", "Buyer", Kind.TEXT),
                        new Column("contact", "Buyer contact", Kind.TEXT),
                        new Column("total", "Total", Kind.MONEY),
                        new Column("paid", "Paid", Kind.MONEY),
                        new Column("cost", "Cost", Kind.MONEY),
                        new Column("profit", "Profit", Kind.MONEY),
                        new Column("due_date", "Due date", Kind.DATE),
                        STATUS,
                        new Column("sold_by", "Sold by", Kind.TEXT),
                        VOIDED_ON,
                        VOID_REASON),
                count("SELECT count(*) FROM retail_sales"),
                PERSONAL,
                COSTS);
        each(
                """
                SELECT s.sale_date, coalesce(s.occurred_at, s.created_at) AS at, s.historical, s.sale_no,
                       b.name AS branch, s.payment_method, coalesce(c.name, s.buyer_name) AS buyer,
                       coalesce(c.contact, s.buyer_contact) AS contact, s.total_minor, s.paid_minor, s.cost_total_minor,
                       s.due_date, s.status, coalesce(u.full_name, r.source_user) AS sold_by, s.voided_at, s.void_reason
                  FROM retail_sales s
                  JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
                  LEFT JOIN retail_customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
                  LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.created_by
                  LEFT JOIN (SELECT target_id, min(source_user) AS source_user FROM retail_import_refs
                              WHERE target_type = 'retail.sale' AND source_user IS NOT NULL
                              GROUP BY target_id) r ON r.target_id = s.id
                 ORDER BY s.sale_date, s.created_at, s.id
                """,
                rs -> rows.row(
                        day(rs, "sale_date"),
                        day(rs, "sale_date"),
                        clock(sheets, rs.getTimestamp("at"), rs.getBoolean("historical")),
                        rs.getString("sale_no"),
                        rs.getString("branch"),
                        plain(rs.getString("payment_method")),
                        rs.getString("buyer"),
                        rs.getString("contact"),
                        money(rs, "total_minor"),
                        money(rs, "paid_minor"),
                        money(rs, "cost_total_minor"),
                        less(rs, "total_minor", "cost_total_minor"),
                        day(rs, "due_date"),
                        plain(rs.getString("status")),
                        rs.getString("sold_by"),
                        sheets.date(rs.getTimestamp("voided_at")),
                        rs.getString("void_reason")));
    }

    /**
     * One row per sale line, with its cost as the sale recorded it: the unit cost per unit sold (the base unit's cost times
     * the unit's size), the line's cost and its profit.
     */
    private void saleLines(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "sale_lines",
                "Sale lines",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("time", "Time", Kind.TIME),
                        new Column("sale_no", "Sale no", Kind.TEXT),
                        BRANCH,
                        new Column("line", "Line", Kind.COUNT),
                        CODE,
                        PRODUCT,
                        CATEGORY,
                        QUANTITY,
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("unit_price", "Selling price", Kind.MONEY),
                        new Column("line_total", "Line total", Kind.MONEY),
                        UNIT_COST,
                        new Column("line_cost", "Line cost", Kind.MONEY),
                        new Column("line_profit", "Line profit", Kind.MONEY),
                        new Column("price_note", "Price changed because", Kind.TEXT),
                        new Column("payment", "Payment", Kind.TEXT),
                        new Column("sold_by", "Sold by", Kind.TEXT),
                        new Column("sale_status", "Sale status", Kind.TEXT)),
                count("SELECT count(*) FROM retail_sale_lines"),
                Set.of(),
                COSTS);
        each(
                """
                SELECT s.sale_date, coalesce(s.occurred_at, s.created_at) AS at, s.historical, s.sale_no,
                       b.name AS branch, l.line_no, p.code, p.description, c.name AS category,
                       coalesce(l.sale_qty, l.qty) AS qty, coalesce(su.name, pu.name) AS unit,
                       coalesce(l.sale_unit_price_minor, l.unit_price_minor) AS unit_price, l.line_total_minor,
                       round(l.unit_cost_minor * coalesce(l.unit_factor, 1))::bigint AS unit_cost, l.line_cost_minor,
                       l.price_override_reason, s.payment_method, coalesce(u.full_name, r.source_user) AS sold_by,
                       s.status
                  FROM retail_sale_lines l
                  JOIN retail_sales s ON s.tenant_id = l.tenant_id AND s.id = l.sale_id
                  JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
                  JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                  LEFT JOIN retail_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
                  LEFT JOIN retail_units su ON su.tenant_id = l.tenant_id AND su.id = l.sale_unit_id
                  LEFT JOIN retail_units pu ON pu.tenant_id = p.tenant_id AND pu.id = p.unit_id
                  LEFT JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.created_by
                  LEFT JOIN (SELECT target_id, min(source_user) AS source_user FROM retail_import_refs
                              WHERE target_type = 'retail.sale' AND source_user IS NOT NULL
                              GROUP BY target_id) r ON r.target_id = s.id
                 ORDER BY s.sale_date, s.created_at, s.id, l.line_no
                """,
                rs -> rows.row(
                        day(rs, "sale_date"),
                        day(rs, "sale_date"),
                        clock(sheets, rs.getTimestamp("at"), rs.getBoolean("historical")),
                        rs.getString("sale_no"),
                        rs.getString("branch"),
                        rs.getInt("line_no"),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getString("category"),
                        rs.getBigDecimal("qty"),
                        rs.getString("unit"),
                        money(rs, "unit_price"),
                        money(rs, "line_total_minor"),
                        money(rs, "unit_cost"),
                        money(rs, "line_cost_minor"),
                        less(rs, "line_total_minor", "line_cost_minor"),
                        rs.getString("price_override_reason"),
                        plain(rs.getString("payment_method")),
                        rs.getString("sold_by"),
                        plain(rs.getString("status"))));
    }

    private void salePayments(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "sale_payments",
                "Sale payments",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("sale_no", "Sale no", Kind.TEXT),
                        BRANCH,
                        new Column("buyer", "Buyer", Kind.TEXT),
                        new Column("method", "Method", Kind.TEXT),
                        new Column("amount", "Amount", Kind.MONEY)),
                count("SELECT count(*) FROM retail_sale_payments"));
        each(
                """
                SELECT sp.paid_on, s.sale_no, b.name AS branch, coalesce(c.name, s.buyer_name) AS buyer, sp.method,
                       sp.amount_minor
                  FROM retail_sale_payments sp
                  JOIN retail_sales s ON s.tenant_id = sp.tenant_id AND s.id = sp.sale_id
                  JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
                  LEFT JOIN retail_customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
                 ORDER BY sp.paid_on, sp.created_at, sp.id
                """,
                rs -> rows.row(
                        day(rs, "paid_on"),
                        day(rs, "paid_on"),
                        rs.getString("sale_no"),
                        rs.getString("branch"),
                        rs.getString("buyer"),
                        plain(rs.getString("method")),
                        money(rs, "amount_minor")));
    }

    private void accountPayments(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "account_payments",
                "Account payments",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("receipt_no", "Receipt no", Kind.TEXT),
                        new Column("buyer", "Buyer", Kind.TEXT),
                        BRANCH,
                        new Column("method", "Method", Kind.TEXT),
                        new Column("amount", "Amount", Kind.MONEY),
                        STATUS,
                        new Column("reversed_on", "Reversed on", Kind.DATE),
                        new Column("reverse_reason", "Reversal reason", Kind.TEXT)),
                count("SELECT count(*) FROM retail_account_payments"));
        each(
                """
                SELECT ap.paid_on, ap.receipt_no, c.name AS buyer, b.name AS branch, ap.method, ap.amount_minor, ap.status,
                       ap.reversed_on, ap.reverse_reason
                  FROM retail_account_payments ap
                  JOIN retail_customers c ON c.tenant_id = ap.tenant_id AND c.id = ap.customer_id
                  LEFT JOIN branches b ON b.tenant_id = ap.tenant_id AND b.id = ap.branch_id
                 ORDER BY ap.paid_on, ap.created_at, ap.id
                """,
                rs -> rows.row(
                        day(rs, "paid_on"),
                        day(rs, "paid_on"),
                        rs.getString("receipt_no"),
                        rs.getString("buyer"),
                        rs.getString("branch"),
                        plain(rs.getString("method")),
                        money(rs, "amount_minor"),
                        plain(rs.getString("status")),
                        day(rs, "reversed_on"),
                        rs.getString("reverse_reason")));
    }

    /** Goods a buyer brought back, a row per line of each credit note, with what became of the goods and the refund. */
    private void returns(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "returns",
                "Returns",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("credit_note_no", "Credit note no", Kind.TEXT),
                        new Column("sale_no", "Sale no", Kind.TEXT),
                        BRANCH,
                        new Column("buyer", "Buyer", Kind.TEXT),
                        new Column("line", "Line", Kind.COUNT),
                        CODE,
                        PRODUCT,
                        QUANTITY,
                        new Column("amount", "Amount", Kind.MONEY),
                        new Column("line_cost", "Line cost", Kind.MONEY),
                        new Column("reason", "Reason", Kind.TEXT),
                        new Column("goods", "Goods", Kind.TEXT),
                        new Column("refund_method", "Refund method", Kind.TEXT),
                        STATUS,
                        VOIDED_ON,
                        VOID_REASON,
                        RECORDED_BY),
                count("SELECT count(*) FROM retail_sale_return_lines"),
                Set.of(),
                COSTS);
        each(
                """
                SELECT rt.returned_on, rt.credit_note_no, s.sale_no, b.name AS branch,
                       coalesce(c.name, s.buyer_name) AS buyer, l.line_no, p.code, p.description,
                       coalesce(l.unit_qty, l.qty) AS qty, l.line_total_minor, l.line_cost_minor, l.reason,
                       l.disposition, rt.refund_method, rt.status, rt.voided_on, rt.void_reason,
                       u.full_name AS recorded_by
                  FROM retail_sale_return_lines l
                  JOIN retail_sale_returns rt ON rt.tenant_id = l.tenant_id AND rt.id = l.return_id
                  JOIN retail_sales s ON s.tenant_id = rt.tenant_id AND s.id = rt.sale_id
                  JOIN branches b ON b.tenant_id = rt.tenant_id AND b.id = rt.branch_id
                  JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                  LEFT JOIN retail_customers c ON c.tenant_id = rt.tenant_id AND c.id = rt.customer_id
                  LEFT JOIN users u ON u.tenant_id = rt.tenant_id AND u.id = rt.created_by
                 ORDER BY rt.returned_on, rt.created_at, rt.id, l.line_no
                """,
                rs -> rows.row(
                        day(rs, "returned_on"),
                        day(rs, "returned_on"),
                        rs.getString("credit_note_no"),
                        rs.getString("sale_no"),
                        rs.getString("branch"),
                        rs.getString("buyer"),
                        rs.getInt("line_no"),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getBigDecimal("qty"),
                        money(rs, "line_total_minor"),
                        money(rs, "line_cost_minor"),
                        plain(rs.getString("reason")),
                        plain(rs.getString("disposition")),
                        plain(rs.getString("refund_method")),
                        plain(rs.getString("status")),
                        day(rs, "voided_on"),
                        rs.getString("void_reason"),
                        rs.getString("recorded_by")));
    }

    // ---- buying ------------------------------------------------------------------------------------

    /**
     * Stock bought, a row per line (ADR-202): the rows {@link #RESTOCKS} gives per branch of a line come together and are
     * folded into one, with the quantity each shop got in its column and the line's amount, the sum of the branch shares.
     */
    private void restocks(DataExportSheets sheets) {
        List<RetailDataOverview.Shop> shops = overview.shops();
        Map<UUID, Integer> at = RetailDataOverview.index(shops);
        List<Column> columns = new ArrayList<>(List.of(
                new Column("date", "Date", Kind.DATE),
                new Column("restock_no", "Restock no", Kind.TEXT),
                new Column("supplier", "Supplier", Kind.TEXT),
                new Column("payment", "Payment", Kind.TEXT),
                new Column("line", "Line", Kind.COUNT),
                CODE,
                PRODUCT,
                CATEGORY));
        columns.addAll(RetailDataOverview.perShop(shops, "quantity", "", Kind.QUANTITY));
        columns.addAll(List.of(
                new Column("cost_price", "Buying price", Kind.MONEY),
                new Column("selling_price", "Selling price", Kind.MONEY),
                new Column("amount", "Amount", Kind.MONEY),
                STATUS,
                VOIDED_ON,
                VOID_REASON,
                RECORDED_BY));
        DatedRows rows =
                sheets.dated("restocks", "Restocks", columns, count("SELECT count(*) FROM retail_purchase_lines"));
        ShopRow[] open = {null};
        long[] amount = {0};
        each(RESTOCKS, rs -> {
            UUID line = rs.getObject("line_id", UUID.class);
            if (open[0] == null || !open[0].key.equals(line)) {
                writeRestock(rows, open[0], amount[0]);
                LocalDate voided = day(rs, "voided_on");
                open[0] = new ShopRow(
                        line,
                        day(rs, "purchased_on"),
                        new Object[] {
                            day(rs, "purchased_on"),
                            rs.getString("purchase_no"),
                            rs.getString("supplier"),
                            plain(rs.getString("payment_method")),
                            rs.getInt("line_no"),
                            rs.getString("code"),
                            rs.getString("description"),
                            rs.getString("category")
                        },
                        shops.size(),
                        new Object[] {
                            money(rs, "cost"),
                            money(rs, "sell_minor"),
                            null,
                            voided == null ? "Active" : "Voided",
                            voided,
                            rs.getString("void_reason"),
                            rs.getString("recorded_by")
                        });
                amount[0] = 0;
            }
            UUID branch = rs.getObject("branch_id", UUID.class);
            open[0].add(branch == null ? null : at.get(branch), rs.getBigDecimal("qty"));
            Long share = money(rs, "amount");
            amount[0] += share == null ? 0 : share;
        });
        writeRestock(rows, open[0], amount[0]);
    }

    private static void writeRestock(DatedRows rows, ShopRow row, long amount) {
        if (row == null) {
            return;
        }
        row.tail[2] = amount;
        rows.row(row.date, row.cells());
    }

    private void receipts(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "goods_receipts",
                "Goods receipts",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("receipt_no", "Receipt no", Kind.TEXT),
                        BRANCH,
                        new Column("supplier", "Supplier", Kind.TEXT),
                        new Column("line", "Line", Kind.COUNT),
                        CODE,
                        PRODUCT,
                        QUANTITY,
                        new Column("cost_price", "Buying price", Kind.MONEY),
                        new Column("line_total", "Line total", Kind.MONEY),
                        STATUS,
                        VOIDED_ON,
                        VOID_REASON,
                        RECORDED_BY),
                count("SELECT count(*) FROM retail_goods_receipt_lines"));
        each(
                """
                SELECT r.received_on, r.receipt_no, b.name AS branch, sup.name AS supplier, l.line_no, p.code,
                       p.description, coalesce(l.unit_qty, l.qty) AS qty, coalesce(l.entered_cost_minor, l.cost_minor) AS cost,
                       l.line_total_minor, r.status, r.voided_on, r.void_reason, u.full_name AS recorded_by
                  FROM retail_goods_receipt_lines l
                  JOIN retail_goods_receipts r ON r.tenant_id = l.tenant_id AND r.id = l.receipt_id
                  JOIN branches b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id
                  JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                  LEFT JOIN retail_suppliers sup ON sup.tenant_id = r.tenant_id AND sup.id = r.supplier_id
                  LEFT JOIN users u ON u.tenant_id = r.tenant_id AND u.id = r.created_by
                 ORDER BY r.received_on, r.created_at, r.id, l.line_no
                """,
                rs -> rows.row(
                        day(rs, "received_on"),
                        day(rs, "received_on"),
                        rs.getString("receipt_no"),
                        rs.getString("branch"),
                        rs.getString("supplier"),
                        rs.getInt("line_no"),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getBigDecimal("qty"),
                        money(rs, "cost"),
                        money(rs, "line_total_minor"),
                        plain(rs.getString("status")),
                        day(rs, "voided_on"),
                        rs.getString("void_reason"),
                        rs.getString("recorded_by")));
    }

    /** The supplier invoices of the purchasing capability (ADR-033): what each said, what is cleared and its status. */
    private void supplierBills(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "supplier_bills",
                "Supplier bills",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("bill_no", "Bill no", Kind.TEXT),
                        new Column("supplier", "Supplier", Kind.TEXT),
                        BRANCH,
                        new Column("supplier_ref", "Supplier's number", Kind.TEXT),
                        new Column("due_date", "Due date", Kind.DATE),
                        new Column("kind", "Kind", Kind.TEXT),
                        new Column("total", "Total", Kind.MONEY),
                        new Column("cleared", "Matched to goods", Kind.MONEY),
                        new Column("variance", "Difference", Kind.MONEY),
                        STATUS,
                        VOIDED_ON,
                        VOID_REASON,
                        RECORDED_BY),
                count("SELECT count(*) FROM retail_supplier_bills"));
        each(
                """
                SELECT sb.bill_date, sb.bill_no, sup.name AS supplier, b.name AS branch, sb.supplier_ref, sb.due_date,
                       sb.kind, sb.total_minor, sb.cleared_minor, sb.variance_minor, sb.status, sb.voided_on,
                       sb.void_reason, u.full_name AS recorded_by
                  FROM retail_supplier_bills sb
                  JOIN retail_suppliers sup ON sup.tenant_id = sb.tenant_id AND sup.id = sb.supplier_id
                  JOIN branches b ON b.tenant_id = sb.tenant_id AND b.id = sb.branch_id
                  LEFT JOIN users u ON u.tenant_id = sb.tenant_id AND u.id = sb.created_by
                 ORDER BY sb.bill_date, sb.created_at, sb.id
                """,
                rs -> rows.row(
                        day(rs, "bill_date"),
                        day(rs, "bill_date"),
                        rs.getString("bill_no"),
                        rs.getString("supplier"),
                        rs.getString("branch"),
                        rs.getString("supplier_ref"),
                        day(rs, "due_date"),
                        plain(rs.getString("kind")),
                        money(rs, "total_minor"),
                        money(rs, "cleared_minor"),
                        money(rs, "variance_minor"),
                        plain(rs.getString("status")),
                        day(rs, "voided_on"),
                        rs.getString("void_reason"),
                        rs.getString("recorded_by")));
    }

    /** What was paid to suppliers, by bill or restock on credit, with a reversal kept and marked. */
    private void supplierPayments(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "supplier_payments",
                "Supplier payments",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("payment_no", "Payment no", Kind.TEXT),
                        new Column("supplier", "Supplier", Kind.TEXT),
                        BRANCH,
                        new Column("method", "Method", Kind.TEXT),
                        new Column("amount", "Amount", Kind.MONEY),
                        new Column("reference", "Reference", Kind.TEXT),
                        STATUS,
                        new Column("reversed_on", "Reversed on", Kind.DATE),
                        new Column("reverse_reason", "Reversal reason", Kind.TEXT),
                        RECORDED_BY),
                count("SELECT count(*) FROM retail_supplier_payments"));
        each(
                """
                SELECT sp.paid_on, sp.payment_no, sup.name AS supplier, b.name AS branch, sp.method, sp.amount_minor,
                       sp.reference, sp.status, sp.reversed_on, sp.reverse_reason, u.full_name AS recorded_by
                  FROM retail_supplier_payments sp
                  JOIN retail_suppliers sup ON sup.tenant_id = sp.tenant_id AND sup.id = sp.supplier_id
                  JOIN branches b ON b.tenant_id = sp.tenant_id AND b.id = sp.branch_id
                  LEFT JOIN users u ON u.tenant_id = sp.tenant_id AND u.id = sp.created_by
                 ORDER BY sp.paid_on, sp.created_at, sp.id
                """,
                rs -> rows.row(
                        day(rs, "paid_on"),
                        day(rs, "paid_on"),
                        rs.getString("payment_no"),
                        rs.getString("supplier"),
                        rs.getString("branch"),
                        plain(rs.getString("method")),
                        money(rs, "amount_minor"),
                        rs.getString("reference"),
                        plain(rs.getString("status")),
                        day(rs, "reversed_on"),
                        rs.getString("reverse_reason"),
                        rs.getString("recorded_by")));
    }

    /** Credit notes from suppliers against their bills. */
    private void supplierCredits(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "supplier_credits",
                "Supplier credits",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("credit_no", "Credit no", Kind.TEXT),
                        new Column("supplier", "Supplier", Kind.TEXT),
                        BRANCH,
                        new Column("bill_no", "Bill no", Kind.TEXT),
                        new Column("supplier_ref", "Supplier's number", Kind.TEXT),
                        new Column("kind", "Kind", Kind.TEXT),
                        new Column("total", "Total", Kind.MONEY),
                        new Column("reason", "Reason", Kind.TEXT),
                        STATUS,
                        VOIDED_ON,
                        VOID_REASON,
                        RECORDED_BY),
                count("SELECT count(*) FROM retail_supplier_credits"));
        each(
                """
                SELECT sc.credit_date, sc.credit_no, sup.name AS supplier, b.name AS branch, sb.bill_no,
                       sc.supplier_ref, sc.kind, sc.total_minor, sc.reason, sc.status, sc.voided_on, sc.void_reason,
                       u.full_name AS recorded_by
                  FROM retail_supplier_credits sc
                  JOIN retail_suppliers sup ON sup.tenant_id = sc.tenant_id AND sup.id = sc.supplier_id
                  JOIN branches b ON b.tenant_id = sc.tenant_id AND b.id = sc.branch_id
                  LEFT JOIN retail_supplier_bills sb ON sb.tenant_id = sc.tenant_id AND sb.id = sc.bill_id
                  LEFT JOIN users u ON u.tenant_id = sc.tenant_id AND u.id = sc.created_by
                 ORDER BY sc.credit_date, sc.created_at, sc.id
                """,
                rs -> rows.row(
                        day(rs, "credit_date"),
                        day(rs, "credit_date"),
                        rs.getString("credit_no"),
                        rs.getString("supplier"),
                        rs.getString("branch"),
                        rs.getString("bill_no"),
                        rs.getString("supplier_ref"),
                        plain(rs.getString("kind")),
                        money(rs, "total_minor"),
                        rs.getString("reason"),
                        plain(rs.getString("status")),
                        day(rs, "voided_on"),
                        rs.getString("void_reason"),
                        rs.getString("recorded_by")));
    }

    // ---- stock -------------------------------------------------------------------------------------

    /**
     * Stock that left without a sale: a row per line of each own use or damage report, valued at cost, with the quantity in
     * its shop's column and a Total (ADR-202).
     */
    private void usage(DataExportSheets sheets) {
        List<RetailDataOverview.Shop> shops = overview.shops();
        Map<UUID, Integer> at = RetailDataOverview.index(shops);
        List<Column> columns = new ArrayList<>(List.of(
                new Column("date", "Date", Kind.DATE),
                new Column("kind", "Kind", Kind.TEXT),
                new Column("reason", "Reason", Kind.TEXT),
                new Column("line", "Line", Kind.COUNT),
                CODE,
                PRODUCT));
        columns.addAll(RetailDataOverview.perShop(shops, "quantity", "", Kind.QUANTITY));
        columns.addAll(List.of(
                UNIT_COST, VALUE_AT_COST, STATUS, new Column("undone_on", "Undone on", Kind.DATE), RECORDED_BY));
        DatedRows rows = sheets.dated(
                "own_use_damaged",
                "Own use and damaged",
                columns,
                count("SELECT count(*) FROM retail_usage_lines"),
                Set.of(),
                COSTS);
        each("""
                SELECT ur.occurred_on, ur.branch_id, ur.kind, ur.reason, l.line_no, p.code, p.description, l.qty,
                       l.unit_cost_minor, l.line_cost_minor, ud.undone_on,
                       coalesce(u.full_name, r.source_user) AS recorded_by
                  FROM retail_usage_lines l
                  JOIN retail_usage_reports ur ON ur.tenant_id = l.tenant_id AND ur.id = l.report_id
                  JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                  LEFT JOIN retail_usage_undos ud ON ud.tenant_id = ur.tenant_id AND ud.report_id = ur.id
                  LEFT JOIN users u ON u.tenant_id = ur.tenant_id AND u.id = ur.created_by
                  LEFT JOIN (SELECT target_id, min(source_user) AS source_user FROM retail_import_refs
                              WHERE target_type = 'retail.usage' AND source_user IS NOT NULL
                              GROUP BY target_id) r ON r.target_id = ur.id
                 ORDER BY ur.occurred_on, ur.created_at, ur.id, l.line_no
                """, rs -> {
            ShopRow row = new ShopRow(
                    null,
                    day(rs, "occurred_on"),
                    new Object[] {
                        day(rs, "occurred_on"),
                        plain(rs.getString("kind")),
                        rs.getString("reason"),
                        rs.getInt("line_no"),
                        rs.getString("code"),
                        rs.getString("description")
                    },
                    shops.size(),
                    new Object[] {
                        money(rs, "unit_cost_minor"),
                        money(rs, "line_cost_minor"),
                        day(rs, "undone_on") == null ? "Active" : "Undone",
                        day(rs, "undone_on"),
                        rs.getString("recorded_by")
                    });
            row.add(at.get(rs.getObject("branch_id", UUID.class)), rs.getBigDecimal("qty"));
            rows.row(row.date, row.cells());
        });
    }

    /**
     * Goods moved between shops, a row per line: what was sent, what arrived and the transfer's state, then a column per
     * shop with what it sent as a minus and what it received as a plus, and a Total, which is what has not arrived yet
     * (ADR-202).
     */
    private void transfers(DataExportSheets sheets) {
        List<RetailDataOverview.Shop> shops = overview.shops();
        Map<UUID, Integer> at = RetailDataOverview.index(shops);
        List<Column> columns = new ArrayList<>(List.of(
                new Column("date", "Date", Kind.DATE),
                new Column("from_branch", "From branch", Kind.TEXT),
                new Column("to_branch", "To branch", Kind.TEXT),
                STATUS,
                new Column("line", "Line", Kind.COUNT),
                CODE,
                PRODUCT,
                new Column("quantity_sent", "Quantity sent", Kind.QUANTITY),
                new Column("quantity_received", "Quantity received", Kind.QUANTITY)));
        columns.addAll(RetailDataOverview.perShop(shops, "change", "", Kind.QUANTITY));
        columns.addAll(List.of(
                UNIT_COST, VALUE_AT_COST, new Column("note", "Note", Kind.TEXT), RECORDED_BY, VOIDED_ON, VOID_REASON));
        DatedRows rows = sheets.dated(
                "transfers",
                "Transfers",
                columns,
                count("SELECT count(*) FROM retail_transfer_lines"),
                Set.of(),
                COSTS);
        each("""
                SELECT t.transfer_date, t.from_branch_id, t.to_branch_id, fb.name AS from_branch, tb.name AS to_branch,
                       t.status, l.line_no, p.code, p.description, l.qty, l.received_qty, l.unit_cost_minor,
                       l.line_cost_minor, t.note, u.full_name AS recorded_by, t.voided_at, t.void_reason
                  FROM retail_transfer_lines l
                  JOIN retail_transfers t ON t.tenant_id = l.tenant_id AND t.id = l.transfer_id
                  JOIN branches fb ON fb.tenant_id = t.tenant_id AND fb.id = t.from_branch_id
                  JOIN branches tb ON tb.tenant_id = t.tenant_id AND tb.id = t.to_branch_id
                  JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                  LEFT JOIN users u ON u.tenant_id = t.tenant_id AND u.id = t.created_by
                 ORDER BY t.transfer_date, t.created_at, t.id, l.line_no
                """, rs -> {
            BigDecimal sent = rs.getBigDecimal("qty");
            BigDecimal received = rs.getBigDecimal("received_qty");
            ShopRow row = new ShopRow(
                    null,
                    day(rs, "transfer_date"),
                    new Object[] {
                        day(rs, "transfer_date"),
                        rs.getString("from_branch"),
                        rs.getString("to_branch"),
                        plain(rs.getString("status")),
                        rs.getInt("line_no"),
                        rs.getString("code"),
                        rs.getString("description"),
                        sent,
                        received
                    },
                    shops.size(),
                    new Object[] {
                        money(rs, "unit_cost_minor"),
                        money(rs, "line_cost_minor"),
                        rs.getString("note"),
                        rs.getString("recorded_by"),
                        sheets.date(rs.getTimestamp("voided_at")),
                        rs.getString("void_reason")
                    });
            row.add(at.get(rs.getObject("from_branch_id", UUID.class)), sent == null ? null : sent.negate());
            row.add(at.get(rs.getObject("to_branch_id", UUID.class)), received);
            rows.row(row.date, row.cells());
        });
    }

    /** Stock counts, a row per item counted: what the app expected, what was counted and the difference it booked. */
    private void stocktakes(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "stocktakes",
                "Stocktakes",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        BRANCH,
                        STATUS,
                        CODE,
                        PRODUCT,
                        new Column("expected", "Expected", Kind.QUANTITY),
                        new Column("counted", "Counted", Kind.QUANTITY),
                        new Column("difference", "Difference booked", Kind.QUANTITY),
                        UNIT_COST,
                        new Column("note", "Note", Kind.TEXT),
                        new Column("counted_by", "Counted by", Kind.TEXT),
                        new Column("committed_by", "Confirmed by", Kind.TEXT)),
                count("SELECT count(*) FROM retail_stocktake_lines"),
                Set.of(),
                COSTS);
        each(
                """
                SELECT (coalesce(st.committed_at, st.created_at) AT TIME ZONE CAST(? AS text))::date AS d,
                       b.name AS branch, st.status, p.code, p.description, l.expected_qty, l.counted_qty, l.committed_variance_qty,
                       l.unit_cost_minor, st.note, cu.full_name AS counted_by, mu.full_name AS committed_by
                  FROM retail_stocktake_lines l
                  JOIN retail_stocktakes st ON st.tenant_id = l.tenant_id AND st.id = l.stocktake_id
                  JOIN branches b ON b.tenant_id = st.tenant_id AND b.id = st.branch_id
                  JOIN retail_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                  LEFT JOIN users cu ON cu.tenant_id = st.tenant_id AND cu.id = st.created_by
                  LEFT JOIN users mu ON mu.tenant_id = st.tenant_id AND mu.id = st.committed_by
                 ORDER BY d, st.created_at, st.id, p.code, l.id
                """,
                rs -> rows.row(
                        day(rs, "d"),
                        day(rs, "d"),
                        rs.getString("branch"),
                        plain(rs.getString("status")),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getBigDecimal("expected_qty"),
                        rs.getBigDecimal("counted_qty"),
                        rs.getBigDecimal("committed_variance_qty"),
                        money(rs, "unit_cost_minor"),
                        rs.getString("note"),
                        rs.getString("counted_by"),
                        rs.getString("committed_by")),
                sheets.zone().getId());
    }

    /**
     * Every stock movement of every branch, in date order: opening balances, restocks, sales, own use and damage,
     * transfers, returns, counts and corrections, voids. For each branch and item the quantities add up to its stock
     * balance, so the balance can be explained from the file. Who recorded it is the user, else the user of the sale it came
     * from, else the old system's user of an imported row.
     */
    private void movements(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "stock_movements",
                "Stock movements",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("time", "Time", Kind.TIME),
                        BRANCH,
                        CODE,
                        PRODUCT,
                        new Column("movement", "Movement", Kind.TEXT),
                        QUANTITY,
                        UNIT_COST,
                        VALUE_AT_COST,
                        new Column("from", "From", Kind.TEXT),
                        new Column("document_no", "Document no", Kind.TEXT),
                        new Column("note", "Note", Kind.TEXT),
                        RECORDED_BY),
                count("SELECT count(*) FROM retail_stock_movements"),
                Set.of(),
                COSTS);
        // Who recorded it from the import record: the movement's own ref, else that of the restock, sale or own use it
        // came from, never the whole import table (review of #1250).
        String own = importedBy("retail.stock_movement");
        String from = importedBy("retail.purchase", "retail.sale", "retail.usage");
        each(
                MOVEMENTS.formatted(own, from),
                rs -> rows.row(
                        day(rs, "d"),
                        day(rs, "d"),
                        clock(sheets, rs.getTimestamp("occurred_at"), rs.getBoolean("historical")),
                        rs.getString("branch"),
                        rs.getString("code"),
                        rs.getString("description"),
                        movement(rs.getString("kind")),
                        rs.getBigDecimal("qty"),
                        money(rs, "unit_cost_minor"),
                        money(rs, "value_at_cost"),
                        source(rs.getString("source_type")),
                        rs.getString("document_no"),
                        rs.getString("note"),
                        rs.getString("recorded_by")),
                sheets.zone().getId());
    }

    // ---- cash --------------------------------------------------------------------------------------

    /**
     * Every entry of the cash book, in one table as the cash book page lists them, each with its own id so the person who
     * recorded it can be found, the old system's user of an imported row included. A repayment has no moment of its own
     * but when it was recorded, so an imported one has no time: the importer records it at the start of its day, never at a
     * moment the source gave (issue #1246).
     */
    private static final String CASH_BOOK = """
        SELECT id, tenant_id, business_date AS d, occurred_at AS at, historical, branch_id,
               'Savings set aside' AS entry, NULL::text AS category, NULL::text AS item, NULL::text AS detail,
               NULL::text AS party, 'cash' AS paid_from, amount_minor, voided_at, void_reason, recorded_by
          FROM retail_daily_savings
        UNION ALL
        SELECT id, tenant_id, business_date, banked_at, historical, branch_id, 'Banked', NULL, NULL, reference,
               NULL, 'cash', amount_minor, voided_at, void_reason, recorded_by
          FROM retail_cash_bankings
        UNION ALL
        SELECT id, tenant_id, business_date, withdrawn_at, historical, branch_id, 'Withdrawal', NULL, NULL, purpose,
               NULL, 'bank', amount_minor, voided_at, void_reason, recorded_by
          FROM retail_cash_withdrawals
        UNION ALL
        SELECT e.id, e.tenant_id, e.business_date, e.occurred_at, e.historical, e.branch_id,
               CASE e.paid_from WHEN 'savings' THEN 'Expense from savings' WHEN 'bank' THEN 'Expense from bank'
                    ELSE 'Expense' END,
               e.category_name, e.item_name, e.explanation, cp.name, e.paid_from, e.amount_minor, e.voided_at,
               e.void_reason, e.recorded_by
          FROM retail_expenses e
          LEFT JOIN retail_cash_parties cp ON cp.tenant_id = e.tenant_id AND cp.id = e.party_id
        UNION ALL
        SELECT a.id, a.tenant_id, a.business_date, a.occurred_at, a.historical, a.branch_id, 'Owner advance', NULL,
               NULL, a.purpose, cp.name, 'cash', a.principal_minor, a.voided_at, a.void_reason, a.recorded_by
          FROM retail_advances a
          LEFT JOIN retail_cash_parties cp ON cp.tenant_id = a.tenant_id AND cp.id = a.party_id
        UNION ALL
        SELECT r.id, r.tenant_id, r.paid_on, CASE WHEN r.historical THEN NULL ELSE r.created_at END, r.historical,
               r.branch_id, 'Advance repaid', NULL, NULL, NULL, cp.name, r.method, r.amount_minor, r.voided_at, r.void_reason, r.recorded_by
          FROM retail_advance_repayments r
          LEFT JOIN retail_advances a ON a.tenant_id = r.tenant_id AND a.id = r.advance_id
          LEFT JOIN retail_cash_parties cp ON cp.tenant_id = a.tenant_id AND cp.id = a.party_id
        """;

    /**
     * The cash book with a direction (ADR-192): In for cash that came into the branch's drawer (a withdrawal from the bank,
     * an advance repaid), Out for cash that left it (savings set aside, banked, an expense, an advance). The signed amount is
     * plus for In and minus for Out, and the running balance adds the signed amounts of the branch's rows that are not voided,
     * in date order. Sales are not in this sheet, so the balance is the movement of these entries, not the cash at hand.
     */
    private void cashBook(DataExportSheets sheets) {
        DatedRows rows = sheets.dated(
                "cash_book",
                "Cash book",
                List.of(
                        new Column("date", "Date", Kind.DATE),
                        new Column("time", "Time", Kind.TIME),
                        BRANCH,
                        new Column("entry", "Entry", Kind.TEXT),
                        new Column("direction", "In or out", Kind.TEXT),
                        CATEGORY,
                        new Column("item", "Item", Kind.TEXT),
                        new Column("detail", "Detail", Kind.TEXT),
                        new Column("party", "Party", Kind.TEXT),
                        new Column("paid_from", "Paid from", Kind.TEXT),
                        new Column("amount", "Amount", Kind.MONEY),
                        new Column("signed_amount", "Signed amount", Kind.MONEY),
                        new Column("running_balance", "Running balance", Kind.MONEY),
                        new Column("voided", "Voided", Kind.TEXT),
                        VOID_REASON,
                        RECORDED_BY),
                count("SELECT count(*) FROM (" + CASH_BOOK + ") x"));
        each(
                "SELECT y.*, sum(CASE WHEN y.voided_at IS NULL THEN y.signed ELSE 0 END)"
                        + " OVER (PARTITION BY y.branch_code, y.branch_id ORDER BY y.d, y.at, y.entry, y.id"
                        + " ROWS UNBOUNDED PRECEDING)::bigint AS balance"
                        + " FROM (SELECT x.id, x.d, x.at, x.historical, x.branch_id, b.code AS branch_code,"
                        + " b.name AS branch, x.entry, x.category, x.item, x.detail, x.party, x.paid_from,"
                        + " x.amount_minor, x.voided_at, x.void_reason,"
                        + " CASE WHEN x.entry IN ('Withdrawal', 'Advance repaid') THEN x.amount_minor"
                        + " ELSE -x.amount_minor END AS signed,"
                        + " coalesce(u.full_name, r.source_user) AS recorded_by"
                        + " FROM (" + CASH_BOOK + ") x"
                        + " JOIN branches b ON b.tenant_id = x.tenant_id AND b.id = x.branch_id"
                        + " LEFT JOIN users u ON u.tenant_id = x.tenant_id AND u.id = x.recorded_by"
                        + " LEFT JOIN "
                        + importedBy(
                                "retail.savings",
                                "retail.banking",
                                "retail.withdrawal",
                                "retail.expense",
                                "retail.advance",
                                "retail.advance_repayment")
                        + " r ON r.target_id = x.id) y"
                        + " ORDER BY y.d, y.at, y.entry, y.id",
                rs -> rows.row(
                        day(rs, "d"),
                        day(rs, "d"),
                        clock(sheets, rs.getTimestamp("at"), rs.getBoolean("historical")),
                        rs.getString("branch"),
                        rs.getString("entry"),
                        rs.getLong("signed") > 0 || "Withdrawal".equals(rs.getString("entry")) ? "In" : "Out",
                        rs.getString("category"),
                        rs.getString("item"),
                        rs.getString("detail"),
                        rs.getString("party"),
                        plain(rs.getString("paid_from")),
                        money(rs, "amount_minor"),
                        money(rs, "signed"),
                        money(rs, "balance"),
                        yesNo(rs.getTimestamp("voided_at") != null),
                        rs.getString("void_reason"),
                        rs.getString("recorded_by")));
    }

    // ---- prices ------------------------------------------------------------------------------------

    /** Every price list with its prices: the item, the unit, the quantity a price starts at and the days it holds. */
    private void priceLists(DataExportSheets sheets) {
        Rows rows = sheets.table(
                "price_lists",
                "Price lists",
                List.of(
                        new Column("price_list", "Price list", Kind.TEXT),
                        new Column("active", "Active", Kind.TEXT),
                        CODE,
                        PRODUCT,
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("min_qty", "From quantity", Kind.QUANTITY),
                        new Column("price", "Price", Kind.MONEY),
                        new Column("valid_from", "Valid from", Kind.DATE),
                        new Column("valid_to", "Valid to", Kind.DATE)));
        each(
                """
                SELECT pl.name, pl.active, p.code, p.description, un.name AS unit, i.min_qty, i.price_minor, i.valid_from,
                       i.valid_to
                  FROM retail_price_list_items i
                  JOIN retail_price_lists pl ON pl.tenant_id = i.tenant_id AND pl.id = i.price_list_id
                  JOIN retail_products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id
                  LEFT JOIN retail_units un ON un.tenant_id = i.tenant_id AND un.id = i.unit_id
                 ORDER BY pl.name, pl.id, p.code, i.min_qty, i.valid_from, i.id
                """,
                rs -> rows.row(
                        rs.getString("name"),
                        yesNo(rs.getBoolean("active")),
                        rs.getString("code"),
                        rs.getString("description"),
                        rs.getString("unit"),
                        rs.getBigDecimal("min_qty"),
                        money(rs, "price_minor"),
                        day(rs, "valid_from"),
                        day(rs, "valid_to")));
    }
}
