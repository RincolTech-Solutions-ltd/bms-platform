package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportFailure;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Masking;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.sales.internal.SalesSummaryApi.Group;
import com.rincoltech.bms.retail.sales.internal.SalesSummaryRepository.Spec;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Export on All sales (issue #1243, ADR-196): the level on screen and its filters, as Excel or PDF. Three tables, all under
 * the very filters of {@code GET /retail/sales/summary} and the sales list (ADR-055: a caller who may not see every seller's
 * sales exports their own; profit only with {@code retail.profit.read} in every shop covered):
 *
 * <ol>
 *   <li>the rows of the level on screen (the months of a year, the shops, the items) with their sales, amount sold and profit;
 *   <li>with more than one shop, the same rows with each shop's amount sold in its own column and a Total column last;
 *   <li>every sale under what is on screen, one row each, numbers as numbers and dates as dates.
 * </ol>
 *
 * <p>A buyer search is run once, at the request, under the caller's own access: the sales it found are frozen in the scope and
 * the search text is kept only masked ({@code Masking.search}), so neither the run, its audit row nor the job holds a phone
 * number in full (issue #1319, the lesson of #1309). Credit sales ({@link CreditSalesExport}) is this file for credit sales
 * only, with the Show filter of its screen.
 */
@Component
class SalesExport implements ScreenExport {

    static final String KEY = "retail.export.sales";
    static final String PERMISSION = "retail.sale.read";

    /** Rows of a level read for the file: far above a screen's page, and still a bound. */
    static final int GROUPS = 5_000;

    /** Sales read per statement for the third table. */
    static final int PAGE = 500;

    /** A search longer than this is cut, as the list's search box would never send more. */
    static final int SEARCH_LENGTH = 100;

    static final String BUYER = "buyer";
    static final String OWING = "owing";
    static final List<String> OWING_CHOICES = List.of("owing", "overdue", "paid");
    static final String DUE = "due";
    static final String SOLD_AS = SalesSummaryRepository.SOLD_AS;
    static final List<String> DUE_CHOICES = List.of("all", "late", "soon", "later");
    static final List<String> METHODS = List.of("cash", "mobile_money", "bank", "credit");

    private final SalesSummaryRepository summaries;
    private final SalesRepository sales;
    private final BusinessClock clock;
    private final CurrentTenant tenant;
    /** The most sales one buyer search may freeze ({@code bms.exports.search-matches}); a wider search is refused. */
    private final int matchesHeld;

    SalesExport(
            SalesSummaryRepository summaries,
            SalesRepository sales,
            BusinessClock clock,
            CurrentTenant tenant,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        this.summaries = summaries;
        this.sales = sales;
        this.clock = clock;
        this.tenant = tenant;
        this.matchesHeld = matchesHeld;
    }

    /** True for Credit sales: credit sales only, with the screen's Show filter. */
    boolean credit() {
        return false;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Sales";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/sales";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return PERMISSION;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                SalesSummaryRepository.LEVELS,
                true,
                List.of(
                        new Param(BUYER, "text", false, "The buyer, phone or sale number searched for."),
                        new Param("payment_method", "enum", false, "How the sales were paid.", METHODS),
                        new Param("product_id", "text", false, "The item filtered on."),
                        new Param("seller_id", "text", false, "The salesperson opened above."),
                        new Param("category_id", "text", false, "The category opened above."),
                        new Param("item_id", "text", false, "The item opened above."),
                        new Param(SOLD_AS, "text", false, "How it was sold: retail, or a price list's id."),
                        ScreenExports.forStaffParam()));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        String level = ScreenExports.level(params, SalesSummaryRepository.LEVELS);
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = principal.branchFilter(PERMISSION, asked.isEmpty() ? null : asked);
        boolean mayProfit = SalesSummaryService.profitVisible(principal, filter);
        // Issue #1881: a file for staff is made as for a person who may see no profit, whatever the caller may see. All
        // sales
        // only; Credit sales keeps its file as it is.
        boolean staff = !credit() && ScreenExports.forStaff(params);
        boolean profit = mayProfit && !staff;
        UUID sellerAsked = uuid(params, "seller_id");
        String owing = credit() ? ReportParams.choice(params, OWING, OWING_CHOICES, null) : null;
        String due = credit() ? ReportParams.choice(params, DUE, DUE_CHOICES, null) : null;
        if (due != null && (owing != null || level != null)) {
            throw ReportParams.invalid(DUE, "Ask for due without owing or a level.");
        }
        // ADR-055: a debt still owing is any seller's of its shop to collect, so that list is not cut to their own
        // sales, as on the screen.
        UUID own = SalesSummaryService.debtsOnly(owing)
                ? null
                : SalesSummaryService.ownSellerOnly(principal, filter, sellerAsked);
        // The caller's own access decides: an owner's file for staff of this level is made, without its profit.
        if ("seller".equals(level) && (!mayProfit || own != null)) {
            throw new ApiException(
                    HttpStatus.FORBIDDEN,
                    "permission_denied",
                    "Permission denied",
                    "The salesperson level is for people who may read profit in every branch shown.");
        }
        LocalDate from = ReportParams.date(params, ScreenExports.FROM, null);
        LocalDate to = ReportParams.date(params, ScreenExports.TO, null);
        if (from != null && to != null && from.isAfter(to)) {
            throw ReportParams.invalid(ScreenExports.FROM, "from is after to.");
        }
        LocalDate today = clock.today(tenant.profile().timezone());

        Map<String, Object> normal = new LinkedHashMap<>();
        if (level != null) {
            normal.put(ScreenExports.LEVEL, level);
        }
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        putIf(normal, ScreenExports.FROM, from);
        putIf(normal, ScreenExports.TO, to);
        String buyer = search(params);
        // Never the raw text: a search by phone is kept with all but its last four digits masked.
        putIf(normal, BUYER, buyer == null ? null : Masking.search(buyer));
        String method = credit() ? "credit" : ReportParams.choice(params, "payment_method", METHODS, null);
        putIf(normal, "payment_method", method);
        putIf(normal, OWING, owing);
        putIf(normal, DUE, due);
        putIf(normal, "product_id", uuid(params, "product_id"));
        putIf(normal, "seller_id", sellerAsked);
        putIf(normal, "category_id", uuid(params, "category_id"));
        putIf(normal, "item_id", uuid(params, "item_id"));
        putIf(normal, SOLD_AS, SalesSummaryService.soldAs(text(params, SOLD_AS)));
        putIf(normal, ScreenExports.FOR_STAFF, staff ? "true" : null);
        List<String> names = filter == null ? List.of() : summaries.branchNames(filter);
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(names, asked.isEmpty()),
                ScreenExports.periodWords(from, to, today),
                today);

        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put(
                "branches",
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        scope.put("profit", profit);
        scope.put("own_seller", own == null ? null : own.toString());
        scope.put(ScreenExports.FOR_STAFF, staff);
        if (buyer != null) {
            Prepared found = new Prepared(normal, scope, today);
            scope.put("matches", ids(matches(found, filter, Search.parse(buyer))));
        }
        return new Prepared(normal, scope, today);
    }

    /** Two files of equal parameters made under different access, or two searches that mask alike, are two files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("branches", run.scope().get("branches"));
        out.put("profit", run.scope().get("profit"));
        out.put("own_seller", run.scope().get("own_seller"));
        out.put("matches", run.scope().get("matches"));
        out.put(ScreenExports.FOR_STAFF, run.scope().get(ScreenExports.FOR_STAFF));
        return out;
    }

    /**
     * The sales the search finds under every other filter of the file, as the caller would page through the list now:
     * run once, at the request (the #1309 lesson). More than {@code bms.exports.search-matches} is refused with a request to narrow it.
     */
    private List<UUID> matches(Prepared run, List<UUID> branches, Search.Query search) {
        if (branches != null && branches.isEmpty()) {
            return List.of();
        }
        Map<String, Object> p = run.params();
        UUID item = uuidOf(p.get("item_id"));
        UUID product = uuidOf(p.get("product_id"));
        List<UUID> found = new ArrayList<>();
        Instant after = null;
        UUID afterId = null;
        while (true) {
            List<SalesApi.Sale> page = sales.page(
                    branches,
                    date(p.get(ScreenExports.FROM)),
                    date(p.get(ScreenExports.TO)),
                    null,
                    (String) p.get("payment_method"),
                    product != null ? product : item,
                    search,
                    null,
                    owingOf(p),
                    run.asOf(),
                    sellerOf(run),
                    uuidOf(p.get("category_id")),
                    null,
                    false,
                    after,
                    afterId,
                    PAGE);
            page.forEach(s -> found.add(s.id()));
            if (found.size() > matchesHeld) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "search_too_wide",
                        "The search finds too many sales",
                        "Narrow the search, the days or the shop and try again.");
            }
            if (page.size() < PAGE) {
                return found;
            }
            after = page.getLast().createdAt();
            afterId = page.getLast().id();
        }
    }

    @Override
    public String describeScope(Prepared run) {
        Object shop = run.params().get(ScreenExports.SHOP);
        boolean own = run.scope().get("own_seller") != null;
        return (shop == null ? "All shops" : String.valueOf(shop)) + (own ? ", your own sales only" : "");
    }

    /**
     * A file made for more shops, with profit, or with other sellers' sales, than the downloader may now see is theirs no
     * longer.
     */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> branches = branches(run);
        List<UUID> now = principal.branchFilter(PERMISSION, branches);
        if (branches == null ? now != null : !now.containsAll(branches)) {
            return false;
        }
        // A file of every seller's sales (or another's, opened above) is refused once
        // the downloader sees their own sales only (ADR-055; review of #1280). Debts still owing are every seller's to
        // collect, as on the screen.
        if (run.scope().get("own_seller") == null
                && !SalesSummaryService.debtsOnly((String) run.params().get(OWING))
                && SalesSummaryService.ownSellerOnly(principal, branches, null) != null) {
            return false;
        }
        boolean profit = Boolean.TRUE.equals(run.scope().get("profit"));
        return !profit || SalesSummaryService.profitVisible(principal, branches);
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Map<String, Object> p = run.params();
        String level = (String) p.get(ScreenExports.LEVEL);
        boolean profit = Boolean.TRUE.equals(run.scope().get("profit"));
        List<UUID> branches = branches(run);
        if (branches != null && branches.isEmpty()) {
            out.note("You may see no shop's sales.");
            return;
        }
        // The shops with sales under these filters: the columns of the second table and the shop of each sale.
        List<Group> shopGroups = whole(summaries.groups(spec(run, "branch", branches, profit)));
        Map<UUID, String> shopNames = new LinkedHashMap<>();
        shopGroups.forEach(g -> shopNames.put(UUID.fromString(g.key()), g.label()));
        // Issue #1881: a file for staff opens on each item sold with its quantity and amount in each shop, whatever the
        // view.
        if (Boolean.TRUE.equals(run.scope().get(ScreenExports.FOR_STAFF))) {
            out.note(ScreenExports.STAFF_NOTE);
            writeStaffItems(run, out, branches, shopNames);
        }

        // Issue #1817: Retail and each price list used; nothing in the file speaks of it when no list was.
        List<Group> ways = whole(summaries.groups(spec(run, SOLD_AS, branches, profit)));
        boolean lists = usesAList(ways);
        // With an item filtered on, a level of whole sales counts all of each sale that holds it, and the ways only the
        // item's own lines: they would not add up to it, so there is no table of them (review of #1819).
        boolean addsUp = p.get("product_id") == null
                || spec(run, level == null ? "method" : level, branches, profit).overLines();
        if (lists && addsUp && !SOLD_AS.equals(level)) {
            writeSoldAs(out, ways, profit);
        }
        // The list of sales is of whole sales, so another item of one can be what was sold at a list.
        lists = lists || (!addsUp && usesAList(summaries.groups(ofEveryItem(run, branches))));

        if (level != null) {
            String word = ScreenExports.levelWord(level);
            List<Group> groups =
                    level.equals("branch") ? shopGroups : whole(summaries.groups(spec(run, level, branches, profit)));
            // Issue #1616: an item level says how many were sold, and its Total counts each sale once, though a sale
            // holds
            // several items; the shops partition the sales, so their counts are the whole one.
            boolean items = level.equals("item") || level.equals("variant");
            boolean lines = items || level.equals("category") || level.equals(SOLD_AS);
            List<Column> columns = new ArrayList<>(
                    List.of(new Column("group", word, Kind.TEXT), new Column("sales_count", "Sales", Kind.COUNT)));
            if (items) {
                columns.add(new Column("quantity", "Quantity sold", Kind.QUANTITY));
            }
            columns.add(new Column("total_minor", "Amount sold", Kind.MONEY));
            if (profit) {
                columns.add(new Column("profit_minor", "Profit", Kind.MONEY));
            }
            columns.add(new Column("voided_count", "Voided", Kind.COUNT));
            ReportOutput.Table table =
                    out.table("groups", "Sales by " + word.toLowerCase(java.util.Locale.ENGLISH), columns);
            long count = 0;
            long total = 0;
            long profitSum = 0;
            long voided = 0;
            for (Group g : groups) {
                List<Object> cells = new ArrayList<>(List.of(title(level, g), g.salesCount()));
                if (items) {
                    cells.add(g.quantity() == null ? BigDecimal.ZERO : new BigDecimal(g.quantity()));
                }
                cells.add(g.totalMinor());
                if (profit) {
                    cells.add(g.profitMinor());
                    profitSum += g.profitMinor() == null ? 0 : g.profitMinor();
                }
                cells.add(g.voidedCount());
                table.row(cells.toArray());
                count += g.salesCount();
                total += g.totalMinor();
                voided += g.voidedCount();
            }
            if (lines) {
                count = shopGroups.stream().mapToLong(Group::salesCount).sum();
                voided = shopGroups.stream().mapToLong(Group::voidedCount).sum();
            }
            List<Object> totals = new ArrayList<>(List.of("Total", count));
            if (items) {
                totals.add(groups.stream()
                        .map(g -> g.quantity() == null ? BigDecimal.ZERO : new BigDecimal(g.quantity()))
                        .reduce(BigDecimal.ZERO, BigDecimal::add));
            }
            totals.add(total);
            if (profit) {
                totals.add(profitSum);
            }
            totals.add(voided);
            table.total(totals.toArray());

            // ADR-196 decision 4: more than one shop, each its own column, the Total last.
            if (shopNames.size() > 1 && !level.equals("branch")) {
                List<ShopColumns.Shop> shops = shopNames.entrySet().stream()
                        .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                        .toList();
                ShopColumns byShop = new ShopColumns(
                        shops, List.of(new Column("group", word, Kind.TEXT)), "Amount sold", Kind.MONEY, GROUPS);
                for (Group g : groups) {
                    byShop.add(
                            g.key(), List.of(title(level, g)), shops.getFirst().id(), null);
                }
                for (ShopColumns.Shop shop : shops) {
                    out.checkpoint();
                    for (Group g : whole(summaries.groups(spec(run, level, List.of(shop.id()), profit)))) {
                        byShop.add(g.key(), List.of(title(level, g)), shop.id(), g.totalMinor());
                    }
                }
                byShop.write(out, "by_shop", "Amount sold by shop", "Total");
            }
        }
        writeSales(run, out, branches, profit, shopNames, lists);
    }

    // JUSTIFICATION-A3: issue #1881's new table; ShopColumns holds one figure per shop and this one holds two
    // (quantity, amount).
    /**
     * Issue #1881: each item sold, with its quantity and amount in each shop and in all, under every filter of the file. The
     * amounts add up down the columns; quantities are in each item's own unit, so only each row adds them across the shops.
     */
    private void writeStaffItems(Prepared run, ReportOutput out, List<UUID> branches, Map<UUID, String> shops) {
        List<Group> items = whole(summaries.groups(spec(run, "item", branches, false)));
        Map<String, Map<UUID, Group>> byShop = new LinkedHashMap<>();
        for (UUID shop : shops.keySet()) {
            out.checkpoint();
            for (Group g : whole(summaries.groups(spec(run, "item", List.of(shop), false)))) {
                byShop.computeIfAbsent(g.key(), k -> new LinkedHashMap<>()).put(shop, g);
            }
        }
        boolean several = shops.size() > 1;
        List<Column> columns = new ArrayList<>(List.of(new Column("item", "Item", Kind.TEXT)));
        int i = 0;
        for (String name : shops.values()) {
            i++;
            columns.add(new Column("qty_" + i, several ? name + " quantity" : "Quantity sold", Kind.QUANTITY));
            columns.add(new Column("amount_" + i, several ? name + " amount" : "Amount sold", Kind.MONEY));
        }
        if (several) {
            columns.add(new Column("quantity", "Total quantity", Kind.QUANTITY));
            columns.add(new Column("total_minor", "Total amount", Kind.MONEY));
        }
        ReportOutput.Table table = out.table("items_by_shop", "Items sold by shop", columns);
        long[] shopTotals = new long[shops.size()];
        long total = 0;
        for (Group item : items) {
            Map<UUID, Group> each = byShop.getOrDefault(item.key(), Map.of());
            List<Object> cells = new ArrayList<>(List.of(title("item", item)));
            BigDecimal qty = BigDecimal.ZERO;
            long amount = 0;
            int s = 0;
            for (UUID shop : shops.keySet()) {
                Group g = each.get(shop);
                BigDecimal q = g == null || g.quantity() == null ? BigDecimal.ZERO : new BigDecimal(g.quantity());
                long a = g == null ? 0 : g.totalMinor();
                cells.add(q);
                cells.add(a);
                qty = qty.add(q);
                amount += a;
                shopTotals[s++] += a;
            }
            if (several) {
                cells.add(qty);
                cells.add(amount);
            }
            total += amount;
            table.row(cells.toArray());
        }
        List<Object> totals = new ArrayList<>(List.of("Total"));
        for (long t : shopTotals) {
            totals.add(null);
            totals.add(t);
        }
        if (several) {
            totals.add(null);
            totals.add(total);
        }
        table.total(totals.toArray());
        out.note("Items sold by shop: quantities are in each item's own unit, so they have no total down the column.");
    }

    private static boolean usesAList(List<Group> ways) {
        return ways.stream().anyMatch(g -> !SalesSummaryRepository.RETAIL.equals(g.key()));
    }

    /** What was sold as, under the file's filters but for the item. */
    private Spec ofEveryItem(Prepared run, List<UUID> branches) {
        Map<String, Object> p = new LinkedHashMap<>(run.params());
        p.remove("product_id");
        return spec(new Prepared(p, run.scope(), run.asOf()), SOLD_AS, branches, false);
    }

    /** The amount sold and the profit of Retail and of each price list, over the lines, adding up to the sales. */
    private static void writeSoldAs(ReportOutput out, List<Group> ways, boolean profit) {
        List<Column> columns = new ArrayList<>(List.of(
                new Column("sold_as", "Sold as", Kind.TEXT),
                new Column("sales_count", "Sales", Kind.COUNT),
                new Column("total_minor", "Amount sold", Kind.MONEY)));
        if (profit) {
            columns.add(new Column("profit_minor", "Profit", Kind.MONEY));
        }
        ReportOutput.Table table = out.table("sold_as", "Retail and price lists", columns);
        for (Group g : ways) {
            List<Object> cells = new ArrayList<>(List.of(g.label(), g.salesCount(), g.totalMinor()));
            if (profit) {
                cells.add(g.profitMinor());
            }
            table.row(cells.toArray());
        }
        // No total of the counts: a sale of both kinds counts in each.
        List<Object> totals = new ArrayList<>(java.util.Arrays.asList(
                "Total", null, ways.stream().mapToLong(Group::totalMinor).sum()));
        if (profit) {
            totals.add(ways.stream().mapToLong(Group::profitMinor).sum());
        }
        table.total(totals.toArray());
    }

    /** What the sale's lines were sold as, in the order of the lines: Retail, Wholesale, or both. */
    static String soldAs(SalesApi.Sale s) {
        return s.lines().stream()
                .map(l -> l.price() == null || l.price().priceListId() == null
                        ? "Retail"
                        : l.price().priceList())
                .distinct()
                .collect(Collectors.joining(", "));
    }

    /** Whether the sale has a line sold this way; every sale when none was asked for. */
    private static boolean holds(SalesApi.Sale s, String soldAs) {
        return soldAs == null
                || s.lines().stream()
                        .map(l -> l.price() == null || l.price().priceListId() == null
                                ? SalesSummaryRepository.RETAIL
                                : l.price().priceListId().toString())
                        .anyMatch(soldAs::equals);
    }

    /** Every sale under the screen's filters, oldest first, a page at a time. */
    private void writeSales(
            Prepared run,
            ReportOutput out,
            List<UUID> branches,
            boolean profit,
            Map<UUID, String> shops,
            boolean lists) {
        Map<String, Object> p = run.params();
        String soldAs = (String) p.get(SOLD_AS);
        List<Column> columns = new ArrayList<>(List.of(
                new Column("sale_date", "Date", Kind.DATE),
                new Column("sale_no", "Sale number", Kind.TEXT),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("payment_method", "Paid by", Kind.TEXT),
                new Column("buyer", "Buyer", Kind.TEXT),
                new Column("status", "Status", Kind.TEXT),
                new Column("total_minor", "Amount", Kind.MONEY),
                new Column("paid_minor", "Paid", Kind.MONEY),
                new Column("balance_minor", "Still owed", Kind.MONEY)));
        if (credit()) {
            columns.add(new Column("due_date", "Due", Kind.DATE));
        }
        // The amount on screen counts a delivery fee left on the account, so the file of the customers who owe says it
        // too.
        boolean fees = p.get(DUE) != null;
        if (fees) {
            columns.add(new Column("delivery_fee_minor", "Delivery fee owed", Kind.MONEY));
        }
        if (profit) {
            columns.add(new Column("profit_minor", "Profit", Kind.MONEY));
        }
        // Last, so the columns an owner's own formulas read stay where they were.
        if (lists) {
            columns.add(new Column("sold_as", "Sold as", Kind.TEXT));
        }
        ReportOutput.Table table = out.table("sales", credit() ? "Credit sales" : "Sales", columns);
        UUID item = uuidOf(p.get("item_id"));
        UUID product = uuidOf(p.get("product_id"));
        Instant after = null;
        UUID afterId = null;
        long total = 0;
        long paid = 0;
        long owed = 0;
        long profitSum = 0;
        long feeSum = 0;
        while (true) {
            out.checkpoint();
            List<SalesApi.Sale> page = sales.page(
                    branches,
                    date(p.get(ScreenExports.FROM)),
                    date(p.get(ScreenExports.TO)),
                    null,
                    (String) p.get("payment_method"),
                    product != null ? product : item,
                    null,
                    null,
                    owingOf(p),
                    run.asOf(),
                    sellerOf(run),
                    uuidOf(p.get("category_id")),
                    matchesOf(run),
                    false,
                    after,
                    afterId,
                    PAGE);
            for (SalesApi.Sale s : page) {
                if (!holds(s, soldAs)) {
                    continue;
                }
                boolean done = "completed".equals(s.status());
                List<Object> cells = new ArrayList<>(java.util.Arrays.asList(
                        s.saleDate(),
                        s.saleNo(),
                        shops.getOrDefault(s.branchId(), ""),
                        SalesSummaryRepository.METHOD_LABELS.getOrDefault(s.paymentMethod(), s.paymentMethod()),
                        s.buyerName() == null ? "" : s.buyerName(),
                        statusWord(s.status()),
                        s.totalMinor(),
                        s.paidMinor(),
                        s.balanceMinor()));
                if (credit()) {
                    cells.add(s.dueDate());
                }
                if (fees) {
                    cells.add(s.deliveryFeeOwedMinor() == null ? 0L : s.deliveryFeeOwedMinor());
                }
                if (profit) {
                    cells.add(s.profitMinor());
                }
                if (lists) {
                    cells.add(soldAs(s));
                }
                table.row(cells.toArray());
                if (done) {
                    total += s.totalMinor();
                    paid += s.paidMinor();
                    owed += s.balanceMinor();
                    feeSum += s.deliveryFeeOwedMinor() == null ? 0 : s.deliveryFeeOwedMinor();
                    profitSum += s.profitMinor() == null ? 0 : s.profitMinor();
                }
            }
            if (page.size() < PAGE) {
                break;
            }
            after = page.getLast().createdAt();
            afterId = page.getLast().id();
        }
        List<Object> totals = new ArrayList<>(java.util.Arrays.asList(
                (Object) null, "Total of completed sales", null, null, null, null, total, paid, owed));
        if (credit()) {
            totals.add(null);
        }
        if (fees) {
            totals.add(feeSum);
        }
        if (profit) {
            totals.add(profitSum);
        }
        if (lists) {
            totals.add(null);
        }
        table.total(totals.toArray());
        if (soldAs != null) {
            out.note("The list of sales is of whole sales that hold a line sold this way, so it can add up to more.");
        }
        out.note("Sales that are not completed (voided) are listed and left out of every total.");
    }

    private Spec spec(Prepared run, String level, List<UUID> branches, boolean profit) {
        Map<String, Object> p = run.params();
        return new Spec(
                level,
                profit,
                branches,
                date(p.get(ScreenExports.FROM)),
                date(p.get(ScreenExports.TO)),
                null,
                (String) p.get("payment_method"),
                uuidOf(p.get("product_id")),
                null,
                owingOf(p),
                run.asOf(),
                sellerOf(run),
                uuidOf(p.get("category_id")),
                uuidOf(p.get("item_id")),
                0,
                GROUPS + 1,
                matchesOf(run),
                (String) p.get(SOLD_AS));
    }

    /**
     * The groups of a level, whole or not at all (review of #1280): a level with more rows than {@link #GROUPS} ends the run
     * {@code report_too_large}, never a short table whose Total adds up only the rows kept.
     */
    static <T> List<T> whole(List<T> groups) {
        if (groups.size() > GROUPS) {
            throw new ReportFailure("report_too_large", "The level has more rows than an export holds.");
        }
        return groups;
    }

    /** The Show filter, or the part of the customers who owe (issue #1509), as {@link SalesRepository#appendFilters} reads it. */
    private static String owingOf(Map<String, Object> p) {
        Object due = p.get(DUE);
        return due == null ? (String) p.get(OWING) : CreditBuyersRepository.BUYERS + due;
    }

    /** The salesperson the figures are cut to: the caller's own sales (ADR-055), else the one opened above, else none. */
    private static UUID sellerOf(Prepared run) {
        UUID own = uuidOf(run.scope().get("own_seller"));
        return own != null ? own : uuidOf(run.params().get("seller_id"));
    }

    private static String title(String level, Group g) {
        if (SalesSummaryRepository.TIME_LEVELS.contains(level)) {
            return ScreenExports.periodKey(level, g.key());
        }
        return g.label() != null ? g.label() : g.key();
    }

    /** The sales the request's search found, or null when there was no search. */
    @SuppressWarnings("unchecked")
    static List<UUID> matchesOf(Prepared run) {
        Object m = run.scope().get("matches");
        return m == null
                ? null
                : ((List<Object>) m)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    private static List<String> ids(List<UUID> ids) {
        return ids.stream().map(UUID::toString).toList();
    }

    /** The search on screen, trimmed and cut to {@link #SEARCH_LENGTH}, or null. */
    static String search(Map<String, Object> params) {
        String text = text(params, BUYER);
        return text == null || text.length() <= SEARCH_LENGTH ? text : text.substring(0, SEARCH_LENGTH);
    }

    @SuppressWarnings("unchecked")
    private static List<UUID> branches(Prepared run) {
        Object b = run.scope().get("branches");
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    private static String statusWord(String status) {
        String s = status == null ? "" : status.replace('_', ' ');
        return s.isEmpty() ? s : s.substring(0, 1).toUpperCase(java.util.Locale.ENGLISH) + s.substring(1);
    }

    private static void putIf(Map<String, Object> map, String key, Object value) {
        if (value != null) {
            map.put(key, value instanceof UUID || value instanceof LocalDate ? value.toString() : value);
        }
    }

    private static String text(Map<String, Object> params, String name) {
        Object v = params.get(name);
        return v == null || String.valueOf(v).isBlank()
                ? null
                : String.valueOf(v).trim();
    }

    private static UUID uuid(Map<String, Object> params, String name) {
        String v = text(params, name);
        if (v == null) {
            return null;
        }
        try {
            return UUID.fromString(v);
        } catch (IllegalArgumentException e) {
            throw ReportParams.invalid(name, "Give an id.");
        }
    }

    private static UUID uuidOf(Object v) {
        return v == null ? null : UUID.fromString(String.valueOf(v));
    }

    private static LocalDate date(Object v) {
        return v == null ? null : LocalDate.parse(String.valueOf(v));
    }
}
