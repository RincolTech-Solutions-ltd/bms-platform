package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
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
import com.rincoltech.bms.retail.reports.internal.CreditApi.AgeingCustomer;
import com.rincoltech.bms.retail.reports.internal.CreditApi.CustomerReport;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.text.Normalizer;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * Export on Customer ageing, the customers who owe (issue #1243 slice 3, ADR-196): the shop and the search on screen. What
 * each customer with a record owes as of the export's business day, by how late it is, with the credit limit and terms; with
 * more than one shop, what each owes with each shop in its own column and a Total last. Every customer, not only the
 * screen's top rows. No cost or profit is in it; the branches the caller may read sales in are frozen at the request.
 */
@Component
class CustomerAgeingExport implements ScreenExport {

    static final String KEY = "retail.export.customer_ageing";
    static final String SALE_READ = "retail.sale.read";
    static final String SEARCH = "q";
    static final String MATCHES = "matches";
    static final String LOOKED_THROUGH = "looked_through";
    /**
     * Every customer who owes, not only the screen's top rows; bounded for the runner's heap at {@code bms.exports.list-rows}
     * (5,000), and the file says when the list was cut there (review of #1309).
     */
    static final int ROWS = 5_000;

    private final CreditService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final RetailCapabilities capabilities;
    private final int rows;
    /** The most customers one search may freeze (bms.exports.search-matches); a wider search is refused. */
    private final int matchesHeld;

    CustomerAgeingExport(
            CreditService service,
            ReportShops shops,
            CurrentTenant tenant,
            BusinessClock clock,
            RetailCapabilities capabilities,
            @Value("${bms.exports.list-rows:" + ROWS + "}") int rows,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        this.service = service;
        this.shops = shops;
        this.tenant = tenant;
        this.clock = clock;
        this.capabilities = capabilities;
        this.rows = rows;
        this.matchesHeld = matchesHeld;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Customer ageing";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/customer-ageing";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return SALE_READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(), false, List.of(new Param(SEARCH, "text", false, "The buyer search on screen.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        // As the screen: customer accounts must be on.
        capabilities.require(RetailCapabilities.CUSTOMER_ACCOUNTS);
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = CurrentPrincipal.require().branchFilter(SALE_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<UUID, String> names = SalesAnalysisExport.within(shops.visible(SALE_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        Object q = params.get(SEARCH);
        ScreenExports.stamp(normal, ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names, shops.closedOf(SALE_READ, names));
        if (q != null && !String.valueOf(q).isBlank()) {
            String text = String.valueOf(q).strip();
            text = text.length() > 100 ? text.substring(0, 100) : text;
            // Issue #1326: the search often is a phone number. It runs once, here, and only its masked text is kept;
            // the job
            // reads the customers it found.
            normal.put(SEARCH, Masking.search(text));
            CustomerReport report = service.customerAgeingOf(filter, today, ShopColumns.HELD_ROWS);
            List<String> found = new ArrayList<>();
            for (AgeingCustomer c : report.customers()) {
                if (matches(c.name(), text)) {
                    found.add(String.valueOf(c.customerId()));
                }
            }
            if (found.size() > matchesHeld) {
                throw new ApiException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "search_too_wide",
                        "The search finds too many customers",
                        "Narrow the search or the shop and try again.");
            }
            scope.put(MATCHES, found);
            scope.put(LOOKED_THROUGH, List.of((long) report.customers().size(), report.customerCount()));
        }
        return new Prepared(normal, scope, today);
    }

    /** Two searches that mask alike (two phones ending the same) are two files. */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put(MATCHES, run.scope().get(MATCHES));
        return out;
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        // As the screen: customer accounts switched off take the file away too.
        return capabilities.enabled(RetailCapabilities.CUSTOMER_ACCOUNTS)
                && ReportShops.stillCovers(SALE_READ, ReportShops.branches(run));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = ReportShops.branches(run);
        Map<UUID, String> shopNames = ReportShops.shops(run);
        // The customers the search found at the request, never its text (issue #1326).
        Set<UUID> found = matches(run);
        boolean q = found != null;
        // As of the export's business day, frozen at the request: the job reads no clock.
        LocalDate today = run.asOf();
        // The search runs before the cut, over every customer the runner may hold, so a match past the cut is not lost.
        CustomerReport report = service.customerAgeingOf(filter, today, q ? ShopColumns.HELD_ROWS : rows);
        List<AgeingCustomer> matched = report.customers().stream()
                .filter(c -> !q || found.contains(c.customerId()))
                .toList();
        List<AgeingCustomer> kept = matched.size() > rows ? matched.subList(0, rows) : matched;
        boolean limits = filter == null;

        ReportOutput.Table table = out.table(
                "customers",
                "Customers who owe, as of " + ScreenExports.day(today),
                List.of(
                        new Column("customer", "Customer", Kind.TEXT),
                        new Column("credit_limit", "Credit limit", Kind.MONEY),
                        new Column("terms_days", "Terms, days", Kind.COUNT),
                        new Column("sale_count", "Credit sales", Kind.COUNT),
                        new Column("oldest_overdue_days", "Oldest overdue, days", Kind.COUNT),
                        new Column("owed_minor", "Owed", Kind.MONEY),
                        new Column("not_due_minor", "Not yet due", Kind.MONEY),
                        new Column("days_1_30_minor", "1 to 30 days", Kind.MONEY),
                        new Column("days_31_60_minor", "31 to 60 days", Kind.MONEY),
                        new Column("days_61_90_minor", "61 to 90 days", Kind.MONEY),
                        new Column("over_90_minor", "Over 90 days", Kind.MONEY),
                        new Column("over_limit", "Over the limit", Kind.TEXT)));
        for (AgeingCustomer c : kept) {
            out.checkpoint();
            CreditApi.Ageing a = c.ageing();
            table.row(
                    c.name() == null ? "" : c.name(),
                    c.creditLimitMinor(),
                    c.termsDays() == null ? null : (long) c.termsDays(),
                    (long) c.saleCount(),
                    c.oldestOverdueDays() == null ? null : (long) c.oldestOverdueDays(),
                    a.owedMinor(),
                    a.notDueMinor(),
                    a.days1To30Minor(),
                    a.days31To60Minor(),
                    a.days61To90Minor(),
                    a.over90Minor(),
                    Boolean.TRUE.equals(c.overLimit()) ? "Yes" : "");
        }
        // The Total is every customer's: the report's own total without a search, every match with one; never only the
        // rows kept (review of #1309).
        CreditApi.Ageing total = !q ? report.totals() : sum(matched);
        boolean whole = !q ? report.customerCount() <= kept.size() : true;
        Long sales =
                whole ? matched.stream().mapToLong(AgeingCustomer::saleCount).sum() : null;
        table.total(
                "Total",
                null,
                null,
                sales,
                null,
                total.owedMinor(),
                total.notDueMinor(),
                total.days1To30Minor(),
                total.days31To60Minor(),
                total.days61To90Minor(),
                total.over90Minor(),
                "");
        ScreenExports.cutNote(out, "Customers who owe", kept.size(), !q ? report.customerCount() : matched.size());
        List<?> lookedThrough = (List<?>) run.scope().get(LOOKED_THROUGH);
        if (q && lookedThrough != null) {
            long seen = ((Number) lookedThrough.get(0)).longValue();
            long all = ((Number) lookedThrough.get(1)).longValue();
            if (all > seen) {
                out.note(String.format(
                        Locale.ENGLISH,
                        "The search looked through the first %,d of %,d customers who owe.",
                        seen,
                        all));
            }
        }

        // ADR-196 decision 4: more than one shop, what each customer owes there in its own column, the Total last.
        if (shopNames.size() > 1) {
            // The customers of the first table only, so the shop columns add up to its rows.
            Set<UUID> keptIds = new HashSet<>();
            kept.forEach(c -> keptIds.add(c.customerId()));
            Map<UUID, List<AgeingCustomer>> each = new LinkedHashMap<>();
            Set<UUID> withFigures = new HashSet<>();
            for (UUID shop : shopNames.keySet()) {
                out.checkpoint();
                List<AgeingCustomer> list =
                        service.customerAgeingOf(List.of(shop), today, ShopColumns.HELD_ROWS).customers().stream()
                                .filter(c -> keptIds.contains(c.customerId()))
                                .toList();
                each.put(shop, list);
                if (!list.isEmpty()) {
                    withFigures.add(shop);
                }
            }
            List<ShopColumns.Shop> columns = ReportShops.columns(run, withFigures);
            if (columns.size() > 1) {
                ShopColumns byShop = new ShopColumns(
                        columns,
                        List.of(new Column("customer", "Customer", Kind.TEXT)),
                        "Owed",
                        Kind.MONEY,
                        ShopColumns.HELD_ROWS);
                for (AgeingCustomer c : kept) {
                    byShop.add(
                            String.valueOf(c.customerId()),
                            Arrays.asList(name(c)),
                            columns.getFirst().id(),
                            null);
                }
                each.forEach((shop, list) -> {
                    for (AgeingCustomer c : list) {
                        byShop.add(
                                String.valueOf(c.customerId()),
                                Arrays.asList(name(c)),
                                shop,
                                c.ageing().owedMinor());
                    }
                });
                byShop.write(out, "owed_by_shop", "What customers owe by shop", "Total");
            }
        }
        if (!limits) {
            out.note("Over the limit is said only in a file of every shop: the limit is measured across all of them.");
        }
        out.note("A sale with no due date counts as not yet due.");
    }

    private static CreditApi.Ageing sum(List<AgeingCustomer> list) {
        long[] t = new long[6];
        for (AgeingCustomer c : list) {
            CreditApi.Ageing a = c.ageing();
            t[0] += a.owedMinor();
            t[1] += a.notDueMinor();
            t[2] += a.days1To30Minor();
            t[3] += a.days31To60Minor();
            t[4] += a.days61To90Minor();
            t[5] += a.over90Minor();
        }
        return new CreditApi.Ageing(t[0], t[1], t[2], t[3], t[4], t[5]);
    }

    private static String name(AgeingCustomer c) {
        return c.name() == null ? "" : c.name();
    }

    /** The customers a search found at the request, or null without a search. */
    @SuppressWarnings("unchecked")
    static Set<UUID> matches(Prepared run) {
        Object m = run.scope().get(MATCHES);
        if (m == null) {
            return null;
        }
        Set<UUID> out = new HashSet<>();
        ((List<Object>) m).forEach(id -> out.add(UUID.fromString(String.valueOf(id))));
        return out;
    }

    /** As the screen's search ({@code matchingBuyers}): every word typed is in the name, folded as the screen folds it. */
    static boolean matches(String name, String q) {
        if (q == null || q.isBlank()) {
            return true;
        }
        String folded = fold(name);
        for (String word : fold(q).split(" ")) {
            if (!word.isEmpty() && !folded.contains(word)) {
                return false;
            }
        }
        return true;
    }

    /** The table of {@code bms_fold} (migration V40) and of the screen's {@code foldText}, letter for letter. */
    static final String FOLD_FROM =
            "àÀáÁâÂãÃäÄåÅāĀăĂąĄçÇćĆčČďĎđĐèÈéÉêÊëËēĒėĖęĘěĚğĞìÌíÍîÎïÏīĪįĮıIłŁľĽñÑńŃňŇòÒóÓôÔõÕöÖøØōŌőŐŕŔřŘśŚšŠşŞșȘťŤţŢțȚùÙúÚûÛüÜūŪůŮűŰųŲýÝÿŸźŹżŻžŽ";

    static final String FOLD_TO =
            "aaaaaaaaaaaaaaaaaaccccccddddeeeeeeeeeeeeeeeeggiiiiiiiiiiiiiillllnnnnnnoooooooooooooooorrrrssssssssttttttuuuuuuuuuuuuuuuuyyyyzzzzzz";

    /** The screen's {@code foldText}: one letter for a combining accent, ligatures spelled out, the table, lower case. */
    static String fold(String text) {
        String t = Normalizer.normalize(text == null ? "" : text, Normalizer.Form.NFC)
                .replace("\u00df", "ss")
                .replace("\u1e9e", "ss")
                .replace("\u00e6", "ae")
                .replace("\u00c6", "ae")
                .replace("\u0153", "oe")
                .replace("\u0152", "oe");
        StringBuilder out = new StringBuilder(t.length());
        for (int i = 0; i < t.length(); i++) {
            char c = t.charAt(i);
            int at = FOLD_FROM.indexOf(c);
            out.append(at >= 0 && at < FOLD_TO.length() ? FOLD_TO.charAt(at) : c);
        }
        return out.toString().toLowerCase(Locale.ROOT);
    }
}
