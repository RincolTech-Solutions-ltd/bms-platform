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
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.CreditApi.Ageing;
import com.rincoltech.bms.retail.reports.internal.CreditApi.Buyer;
import com.rincoltech.bms.retail.reports.internal.CreditApi.Overdue;
import com.rincoltech.bms.retail.reports.internal.CreditApi.PaymentDay;
import com.rincoltech.bms.retail.reports.internal.CreditApi.Report;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Credit control (issue #1243 slice 2, ADR-196): the shop and payment days on screen. What every credit buyer owes
 * by days past due as of the export's day, every overdue sale, and the payments received in the period; with more than one
 * shop, what each buyer owes with each shop in its own column and a Total last. No cost or profit is in it; the branches the
 * caller may read sales in are frozen at the request.
 */
@Component
class CreditControlExport implements ScreenExport {

    static final String KEY = "retail.export.credit_control";
    static final String SALE_READ = "retail.sale.read";
    static final String SORT = "sort";
    /**
     * Every buyer and overdue sale, not only the screen's top rows; bounded for the runner's heap at {@code
     * bms.exports.list-rows} (5,000), and the file says when a list was cut there (review of #1309).
     */
    static final int ROWS = 5_000;

    private final CreditService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int rows;

    CreditControlExport(
            CreditService service,
            ReportShops shops,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value("${bms.exports.list-rows:" + ROWS + "}") int rows) {
        this.service = service;
        this.shops = shops;
        this.tenant = tenant;
        this.clock = clock;
        this.rows = rows;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Credit control";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/credit-control";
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
                List.of(),
                true,
                List.of(new Param(
                        SORT, "enum", false, "The overdue sales by amount or by age.", List.of("amount", "age"))));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = CurrentPrincipal.require().branchFilter(SALE_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Window w = AnalyticsSupport.window(
                ReportParams.date(params, ScreenExports.FROM, null),
                ReportParams.date(params, ScreenExports.TO, null),
                today);
        Map<UUID, String> names = SalesAnalysisExport.within(shops.visible(SALE_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, w.from().toString());
        normal.put(ScreenExports.TO, w.to().toString());
        normal.put(SORT, ReportParams.choice(params, SORT, List.of("amount", "age"), "amount"));
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                ScreenExports.periodWords(w.from(), w.to(), today),
                today);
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
        Window w = new Window(
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM))),
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO))));
        String sort = String.valueOf(run.params().get(SORT));
        // As of the export's business day, frozen at the request: the job reads no clock.
        LocalDate today = run.asOf();
        Report report = service.reportOf(filter, w, today, rows, sort);

        ReportOutput.Table buyers = out.table("buyers", "What buyers owe", ageingColumns("Buyer"));
        for (Buyer b : report.buyers()) {
            out.checkpoint();
            buyers.row(ageingCells(b.name(), b.saleCount(), b.oldestOverdueDays(), b.ageing()));
        }
        buyers.total(ageingCells("Total", report.buyerCount(), null, report.totals()));

        // ADR-196 decision 4: more than one shop, what each buyer owes there in its own column, the Total last.
        // Each shop read on its own first, so a closed shop with figures keeps its column and one without has none.
        Map<UUID, List<Buyer>> each = new java.util.LinkedHashMap<>();
        if (shopNames.size() > 1) {
            for (UUID shop : shopNames.keySet()) {
                out.checkpoint();
                each.put(
                        shop,
                        service.reportOf(List.of(shop), w, today, rows, sort).buyers());
            }
        }
        java.util.Set<UUID> withFigures = new java.util.HashSet<>();
        each.forEach((shop, list) -> {
            if (!list.isEmpty()) {
                withFigures.add(shop);
            }
        });
        List<ShopColumns.Shop> columns = ReportShops.columns(run, withFigures);
        if (columns.size() > 1) {
            ShopColumns byShop = new ShopColumns(
                    columns,
                    List.of(new Column("buyer", "Buyer", Kind.TEXT)),
                    "Owed",
                    Kind.MONEY,
                    ShopColumns.HELD_ROWS);
            for (Buyer b : report.buyers()) {
                byShop.add(
                        String.valueOf(b.customerId()) + b.name(),
                        List.of(b.name() == null ? "" : b.name()),
                        columns.getFirst().id(),
                        null);
            }
            each.forEach((shop, list) -> {
                for (Buyer b : list) {
                    byShop.add(
                            String.valueOf(b.customerId()) + b.name(),
                            List.of(b.name() == null ? "" : b.name()),
                            shop,
                            b.ageing().owedMinor());
                }
            });
            byShop.write(out, "owed_by_shop", "What buyers owe by shop", "Total");
        }

        ReportOutput.Table overdue = out.table(
                "overdue",
                "Overdue sales",
                List.of(
                        new Column("sale_no", "Sale", Kind.TEXT),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("buyer", "Buyer", Kind.TEXT),
                        new Column("sale_date", "Sold on", Kind.DATE),
                        new Column("due_date", "Due on", Kind.DATE),
                        new Column("days_overdue", "Days overdue", Kind.COUNT),
                        new Column("total_minor", "Sale total", Kind.MONEY),
                        new Column("outstanding_minor", "Still owed", Kind.MONEY)));
        long owed = 0;
        for (Overdue o : report.overdue()) {
            out.checkpoint();
            overdue.row(
                    o.saleNo(),
                    shopNames.getOrDefault(o.branchId(), ""),
                    o.buyerName(),
                    o.saleDate(),
                    o.dueDate(),
                    (long) o.daysOverdue(),
                    o.totalMinor(),
                    o.outstandingMinor());
            owed += o.outstandingMinor();
        }
        // A list cut at the limit totals every overdue sale from the report's own ageing, never only the rows kept.
        boolean cut = report.overdueCount() > report.overdue().size();
        Ageing all = report.totals();
        overdue.total(
                "Total",
                null,
                null,
                null,
                null,
                null,
                null,
                cut ? all.days1To30Minor() + all.days31To60Minor() + all.days61To90Minor() + all.over90Minor() : owed);
        ScreenExports.cutNote(out, "What buyers owe", report.buyers().size(), report.buyerCount());
        ScreenExports.cutNote(out, "Overdue sales", report.overdue().size(), report.overdueCount());

        ReportOutput.Table payments = out.table(
                "payments",
                "Payments received",
                List.of(
                        new Column("date", "Day", Kind.DATE),
                        new Column("method", "Paid by", Kind.TEXT),
                        new Column("count", "Payments", Kind.COUNT),
                        new Column("amount_minor", "Amount", Kind.MONEY)));
        for (PaymentDay p : report.payments()) {
            out.checkpoint();
            payments.row(p.date(), p.method(), (long) p.count(), p.amountMinor());
        }
        payments.total(null, "Total", null, report.paymentsMinor());
    }

    private static List<Column> ageingColumns(String word) {
        return List.of(
                new Column("name", word, Kind.TEXT),
                new Column("sale_count", "Credit sales", Kind.COUNT),
                new Column("oldest_overdue_days", "Oldest overdue, days", Kind.COUNT),
                new Column("owed_minor", "Owed", Kind.MONEY),
                new Column("not_due_minor", "Not yet due", Kind.MONEY),
                new Column("days_1_30_minor", "1 to 30 days", Kind.MONEY),
                new Column("days_31_60_minor", "31 to 60 days", Kind.MONEY),
                new Column("days_61_90_minor", "61 to 90 days", Kind.MONEY),
                new Column("over_90_minor", "Over 90 days", Kind.MONEY));
    }

    private static Object[] ageingCells(String name, int count, Integer oldest, Ageing a) {
        return new Object[] {
            name,
            (long) count,
            oldest == null ? null : (long) oldest,
            a.owedMinor(),
            a.notDueMinor(),
            a.days1To30Minor(),
            a.days31To60Minor(),
            a.days61To90Minor(),
            a.over90Minor()
        };
    }
}
