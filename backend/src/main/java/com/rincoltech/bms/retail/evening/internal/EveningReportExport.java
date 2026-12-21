package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Cancel;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Item;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Owing;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Seller;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.stereotype.Component;

/**
 * Export on the Evening report (issue #1307, slice 3b of #1243, ADR-196 and ADR-204): the day on screen, live or as sent to
 * WhatsApp, as Excel or PDF. The day's figures have each shop in its own column and the report's own all-shops figure last
 * (never a sum made here), then the top items, what is running out, who owes most, who sold what and what was cancelled, as
 * the page lists them. The report shows profit and names for every shop, so it is the owner's: whoever asks, and again
 * whoever downloads, needs profit access in every shop, and the operator must have opened the evening report for the
 * business.
 */
@Component
class EveningReportExport implements ScreenExport {

    static final String KEY = "retail.export.evening_report";
    static final String DATE = "date";
    static final String FIGURES = "figures";
    static final List<String> CHOICES = List.of("now", "as_sent");

    private final EveningReportService reports;
    private final EveningSettingsService settings;
    private final Branches branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    EveningReportExport(
            EveningReportService reports,
            EveningSettingsService settings,
            Branches branches,
            CurrentTenant tenant,
            BusinessClock clock) {
        this.reports = reports;
        this.settings = settings;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Evening report";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/evening-report";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return EveningController.PROFIT_READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(),
                false,
                List.of(
                        new Param(DATE, "date", false, "The day on screen; today when left out."),
                        new Param(FIGURES, "enum", false, "The figures now, or the copy sent to WhatsApp.", CHOICES)));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        EveningController.requireEveryShop();
        if (!settings.allowed()) {
            throw EveningController.notOpen();
        }
        LocalDate today = clock.today(tenant.profile().timezone());
        LocalDate day = ReportParams.date(params, DATE, today);
        if (day.isAfter(today)) {
            throw ApiException.rule("evening_report_future", "Pick today or an earlier day.");
        }
        String figures = ReportParams.choice(params, FIGURES, CHOICES, "now");
        // 404 evening_report_not_sent now, at the button, rather than a failed file later.
        Report sent = "as_sent".equals(figures) ? reports.report(day, true) : null;
        Map<String, Object> normal = new LinkedHashMap<>();
        normal.put(DATE, day.toString());
        normal.put(FIGURES, figures);
        ScreenExports.stamp(normal, shopWords(settings.read().branchIds(), sent), ScreenExports.day(day), today);
        return new Prepared(normal, Map.of(), today);
    }

    /** The scope of a file asked for by replying to the evening message: who asked is the number, not a signed-in person. */
    static final String ASKED_BY = "asked_by";

    static final String BY_REPLY = "whatsapp_reply";

    /**
     * The copy sent to WhatsApp of {@code day}, prepared for a file asked for by replying to the evening message (issue #1331,
     * ADR-205). No one is signed in: the reply has already been matched to a number on the owner's list and to the day of the
     * message, so the access frozen is the owner's, as the message itself is; the parameters are the button's, with no
     * number among them. Runs bound to the business, in the caller's transaction.
     */
    Prepared forReply(LocalDate day) {
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> normal = new LinkedHashMap<>();
        normal.put(DATE, day.toString());
        normal.put(FIGURES, "as_sent");
        ScreenExports.stamp(
                normal,
                shopWords(settings.read().branchIds(), reports.report(day, true)),
                ScreenExports.day(day),
                today);
        return new Prepared(normal, Map.of(ASKED_BY, BY_REPLY), today);
    }

    /**
     * The shop words of the file name. The copy as sent ({@code sent} not null) names its shops as the stored report does,
     * so a shop renamed since does not rename an old report's file (issue #1314); the figures now use today's names.
     */
    private String shopWords(List<UUID> chosen, Report sent) {
        if (chosen == null) {
            return "All shops";
        }
        List<String> names = sent != null
                ? sent.shops().stream().map(ShopDay::name).toList()
                : branches.all().stream()
                        .filter(b -> chosen.contains(b.id()))
                        .map(Branches.Branch::name)
                        .toList();
        return ScreenExports.shopWords(names, false);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /** Still the owner's: profit access in every shop, and the evening report still open for the business. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal p = CurrentPrincipal.require();
        return p.scopeOf(EveningController.PROFIT_READ)
                        .map(Principal.BranchScope::all)
                        .orElse(false)
                && settings.allowed();
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        LocalDate day = LocalDate.parse(String.valueOf(run.params().get(DATE)));
        boolean asSent = "as_sent".equals(run.params().get(FIGURES));
        Report r = reports.report(day, asSent);
        ZoneId zone = r.timezone() == null ? tenant.profile().timezone() : ZoneId.of(r.timezone());

        // ADR-196 decision 4: each shop in its own column, then the report's own all-shops figure (review of #1309: a
        // total
        // is the report's, never summed from the columns kept).
        List<ShopDay> shops = r.shops();
        boolean several = shops.size() > 1;
        List<Column> columns = new ArrayList<>();
        columns.add(new Column("figure", "Figure", Kind.TEXT));
        for (int i = 0; i < shops.size(); i++) {
            columns.add(new Column("shop_" + (i + 1), shops.get(i).name(), Kind.MONEY));
        }
        if (several || shops.isEmpty()) {
            columns.add(new Column("total", "Total", Kind.MONEY));
        }
        ReportOutput.Table money = out.table("day", "The day, " + ScreenExports.day(day), columns);
        figure(money, "Sales", shops, r.total(), several, ShopDay::salesMinor);
        figure(money, "Cash", shops, r.total(), several, ShopDay::cashMinor);
        figure(money, "Mobile money", shops, r.total(), several, ShopDay::mobileMoneyMinor);
        figure(money, "On credit", shops, r.total(), several, ShopDay::creditMinor);
        figure(money, "Other payments", shops, r.total(), several, ShopDay::otherMinor);
        figure(money, "Profit", shops, r.total(), several, ShopDay::profitMinor);
        figure(money, "Expenses", shops, r.total(), several, ShopDay::expensesMinor);
        figure(money, "Put aside as savings", shops, r.total(), several, ShopDay::savingsMinor);
        figure(money, "Cash expected in the drawer", shops, r.total(), several, ShopDay::cashExpectedMinor);
        figure(money, "Expected to bank", shops, r.total(), several, ShopDay::expectedToBankMinor);
        figure(money, "Banked", shops, r.total(), several, ShopDay::bankedMinor);
        // A day with nothing to compare is an empty cell, never a 0 that reads as no sales (issue #1313).
        figure(
                money,
                "Sales the day before",
                shops,
                r.total(),
                several,
                d -> d.yesterday() == null ? null : d.yesterday().salesMinor());
        figure(
                money,
                "Sales the same day last week",
                shops,
                r.total(),
                several,
                d -> d.lastWeek() == null ? null : d.lastWeek().salesMinor());

        List<Column> countColumns = new ArrayList<>(columns.stream()
                .map(c -> c.kind() == Kind.MONEY ? new Column(c.key(), c.label(), Kind.COUNT) : c)
                .toList());
        ReportOutput.Table counts = out.table("sales_count", "Sales made", countColumns);
        figure(counts, "Sales made", shops, r.total(), several, ShopDay::saleCount);

        ReportOutput.Table items = out.table(
                "top_items",
                "Top items",
                List.of(
                        new Column("item", "Item", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("quantity", "Quantity", Kind.QUANTITY),
                        new Column("sales_minor", "Sales", Kind.MONEY)));
        for (Item i : r.topItems()) {
            items.row(i.name(), i.unit(), number(i.quantity()), i.salesMinor());
        }

        ReportOutput.Table running = out.table(
                "running_out",
                "About to run out",
                List.of(
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("item", "Item", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("left", "Left", Kind.QUANTITY),
                        new Column("days_left", "Days left", Kind.COUNT)));
        for (RunningOut o : r.runningOut()) {
            running.row(o.shop(), o.name(), o.unit(), number(o.left()), (long) o.daysLeft());
        }

        ReportOutput.Table owing = out.table(
                "owing",
                "Who owes most",
                List.of(
                        new Column("buyer", "Buyer", Kind.TEXT),
                        new Column("owed_minor", "Owed", Kind.MONEY),
                        new Column("overdue_minor", "Overdue", Kind.MONEY),
                        new Column("oldest_days", "Oldest, days", Kind.COUNT)));
        for (Owing o : r.owing()) {
            owing.row(o.name(), o.owedMinor(), o.overdueMinor(), o.oldestDays() == null ? null : (long) o.oldestDays());
        }

        ReportOutput.Table sellers = out.table(
                "sellers",
                "Who sold",
                List.of(
                        new Column("seller", "Seller", Kind.TEXT),
                        new Column("sales_minor", "Sales", Kind.MONEY),
                        new Column("sale_count", "Sales made", Kind.COUNT)));
        for (Seller s : r.sellers()) {
            sellers.row(s.name(), s.salesMinor(), s.saleCount());
        }

        ReportOutput.Table cancels = out.table(
                "cancels",
                "Cancelled and returned",
                List.of(
                        new Column("what", "What", Kind.TEXT),
                        new Column("sale_no", "Sale", Kind.TEXT),
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("at", "At", Kind.TIME),
                        new Column("by", "By", Kind.TEXT),
                        new Column("reason", "Reason", Kind.TEXT),
                        new Column("value_minor", "Value", Kind.MONEY)));
        for (Cancel c : r.cancels()) {
            cancels.row(
                    c.kind(),
                    c.saleNo(),
                    c.shop(),
                    c.at() == null
                            ? null
                            : c.at().atZone(zone).toLocalTime().withSecond(0).withNano(0),
                    c.by(),
                    c.reason(),
                    c.valueMinor());
        }

        if (asSent) {
            out.note("The figures as sent to WhatsApp" + (r.sentAt() == null ? "." : ", at the time on the message."));
            for (String line : r.aiLines()) {
                out.note("What to look at: " + line);
            }
        } else {
            out.note("The figures now; a sale recorded later for this day is in them.");
        }
        out.note("The shops are the ones chosen in the evening report's settings.");
    }

    /** One figure across the shops, then the report's own all-shops figure. */
    private static void figure(
            ReportOutput.Table table,
            String label,
            List<ShopDay> shops,
            ShopDay total,
            boolean several,
            Function<ShopDay, Long> of) {
        List<Object> cells = new ArrayList<>();
        cells.add(label);
        for (ShopDay s : shops) {
            cells.add(of.apply(s));
        }
        if (several || shops.isEmpty()) {
            cells.add(of.apply(total));
        }
        table.row(cells.toArray());
    }

    private static BigDecimal number(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return new BigDecimal(text.strip());
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
