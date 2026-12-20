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
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.reports.internal.CreditApi.AgeingCustomer;
import com.rincoltech.bms.retail.reports.internal.CreditApi.CustomerReport;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.text.Normalizer;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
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
    /** Every customer who owes, not only the screen's top rows; bounded for the runner's heap. */
    static final int ROWS = 5_000;

    private final CreditService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final RetailCapabilities capabilities;

    CustomerAgeingExport(
            CreditService service,
            ReportShops shops,
            CurrentTenant tenant,
            BusinessClock clock,
            RetailCapabilities capabilities) {
        this.service = service;
        this.shops = shops;
        this.tenant = tenant;
        this.clock = clock;
        this.capabilities = capabilities;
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
        if (q != null && !String.valueOf(q).isBlank()) {
            String text = String.valueOf(q).strip();
            normal.put(SEARCH, text.length() > 100 ? text.substring(0, 100) : text);
        }
        ScreenExports.stamp(normal, ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()), null, today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names, shops.closedOf(SALE_READ, names));
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        return ReportShops.stillCovers(SALE_READ, ReportShops.branches(run));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        List<UUID> filter = ReportShops.branches(run);
        Map<UUID, String> shopNames = ReportShops.shops(run);
        String q = run.params().get(SEARCH) == null
                ? null
                : String.valueOf(run.params().get(SEARCH));
        // As of the export's business day, frozen at the request: the job reads no clock.
        LocalDate today = run.asOf();
        CustomerReport report = service.customerAgeingOf(filter, today, ROWS);
        List<AgeingCustomer> rows =
                report.customers().stream().filter(c -> matches(c.name(), q)).toList();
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
        long[] sums = new long[6];
        long sales = 0;
        for (AgeingCustomer c : rows) {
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
            sales += c.saleCount();
            long[] each = {
                a.owedMinor(),
                a.notDueMinor(),
                a.days1To30Minor(),
                a.days31To60Minor(),
                a.days61To90Minor(),
                a.over90Minor()
            };
            for (int i = 0; i < sums.length; i++) {
                sums[i] += each[i];
            }
        }
        table.total("Total", null, null, sales, null, sums[0], sums[1], sums[2], sums[3], sums[4], sums[5], "");

        // ADR-196 decision 4: more than one shop, what each customer owes there in its own column, the Total last.
        if (shopNames.size() > 1) {
            Map<UUID, List<AgeingCustomer>> each = new LinkedHashMap<>();
            Set<UUID> withFigures = new HashSet<>();
            for (UUID shop : shopNames.keySet()) {
                out.checkpoint();
                List<AgeingCustomer> list = service.customerAgeingOf(List.of(shop), today, ROWS).customers().stream()
                        .filter(c -> matches(c.name(), q))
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
                for (AgeingCustomer c : rows) {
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

    private static String name(AgeingCustomer c) {
        return c.name() == null ? "" : c.name();
    }

    /** As the screen's search: every word typed is in the name, ignoring case and accents. */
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

    static String fold(String text) {
        String plain = Normalizer.normalize(text == null ? "" : text, Normalizer.Form.NFKD)
                .replaceAll("\\p{M}+", "");
        return plain.toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").strip();
    }
}
