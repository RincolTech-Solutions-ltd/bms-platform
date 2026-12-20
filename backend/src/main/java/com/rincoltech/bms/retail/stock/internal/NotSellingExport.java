package com.rincoltech.bms.retail.stock.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.stock.internal.SellingStockService.Quiet;
import com.rincoltech.bms.retail.stock.internal.SellingStockService.QuietItem;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on My stock's Not selling lately (issue #1311 and #1289, slice 3c of #1243, ADR-196): the one shop on screen, the
 * hidden items or the others as the Show hidden switch stands, the most stock first, with the other shops where each item
 * still sells. Read by the same query as {@code GET /retail/stock/not-selling}, as of the export's business day, cut at {@code
 * bms.exports.list-rows} with a note. The shop must be one the caller reads the stock of; the shops the caller could see when
 * it was made are frozen, and the file is refused at download once any of them is out of the downloader's sight.
 */
@Component
class NotSellingExport implements ScreenExport {

    static final String KEY = "retail.export.not_selling";
    static final String HIDDEN = "hidden";

    /** The most rows in the file; the rest are said in a note (review of #1309). */
    static final int ROWS = 5_000;

    private final SellingStockService service;
    private final BusinessClock clock;
    private final CurrentTenant tenant;
    private final int rows;

    NotSellingExport(
            SellingStockService service,
            BusinessClock clock,
            CurrentTenant tenant,
            @Value("${bms.exports.list-rows:" + ROWS + "}") int rows) {
        this.service = service;
        this.clock = clock;
        this.tenant = tenant;
        this.rows = rows;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Not selling lately";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/stock";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return StockMinimumService.READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(),
                false,
                List.of(new Param(HIDDEN, "enum", false, "The hidden items instead of the others.", List.of("yes"))));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        // The list is a shop's own, as on screen: All shops asks for one.
        if (asked.size() != 1) {
            throw ReportParams.invalid(ScreenExports.BRANCHES, "Choose one shop.");
        }
        UUID branch = asked.getFirst();
        if (!service.readable(branch)) {
            throw ReportParams.invalid(ScreenExports.BRANCHES, "No such active branch in your scope.");
        }
        boolean hidden = "yes".equals(ReportParams.choice(params, HIDDEN, List.of("yes"), null));
        LocalDate today = clock.today(tenant.profile().timezone());
        int days = service.windowDays();
        String name = service.shopName(branch);

        Map<String, Object> normal = new LinkedHashMap<>();
        normal.put(ScreenExports.BRANCHES, List.of(branch.toString()));
        if (hidden) {
            normal.put(HIDDEN, "yes");
        }
        ScreenExports.stamp(normal, name, null, today);

        Map<String, Object> scope = new LinkedHashMap<>();
        scope.put("branch", branch.toString());
        scope.put("days", days);
        // The other shops the caller can see, by name, for Still sells at: the job has no principal to ask.
        Map<String, Object> others = new LinkedHashMap<>();
        service.otherShops(branch).forEach((id, n) -> others.put(id.toString(), n));
        scope.put("others", others);
        List<UUID> sight = principal.branchFilter(StockMinimumService.READ, null);
        scope.put(
                "stock_scope",
                sight == null ? null : sight.stream().map(UUID::toString).toList());
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    /**
     * Two files of equal parameters made by people who see different shops are different files: Still sells at names the
     * shops the maker could see (review of #1318).
     */
    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("stock_scope", run.scope().get("stock_scope"));
        out.put("others", run.scope().get("others"));
        return out;
    }

    /** The shop and every shop Still sells at may name are still the downloader's to read, else the file is theirs no longer. */
    @Override
    @SuppressWarnings("unchecked")
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        UUID branch = UUID.fromString(String.valueOf(run.scope().get("branch")));
        if (!principal.may(StockMinimumService.READ, branch)) {
            return false;
        }
        Object s = run.scope().get("stock_scope");
        List<UUID> frozen = s == null
                ? null
                : ((List<Object>) s)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
        List<UUID> now = principal.branchFilter(StockMinimumService.READ, frozen);
        return frozen == null ? now == null : now.containsAll(frozen);
    }

    @Override
    @SuppressWarnings("unchecked")
    public void query(Prepared run, ReportOutput out) {
        UUID branch = UUID.fromString(String.valueOf(run.scope().get("branch")));
        int days = ((Number) run.scope().get("days")).intValue();
        boolean hidden = "yes".equals(run.params().get(HIDDEN));
        Map<UUID, String> others = new LinkedHashMap<>();
        Object o = run.scope().get("others");
        if (o != null) {
            ((Map<String, Object>) o).forEach((id, n) -> others.put(UUID.fromString(id), String.valueOf(n)));
        }
        // As of the export's business day, frozen at the request: the job reads no clock.
        LocalDate since = run.asOf().minusDays(days - 1L);
        Quiet quiet = service.quietOf(branch, hidden, since, rows, others);

        ReportOutput.Table table = out.table(
                "not_selling",
                hidden ? "Hidden until they sell again" : "Not selling lately",
                List.of(
                        new Column("item", "Item", Kind.TEXT),
                        new Column("code", "Code", Kind.TEXT),
                        new Column("category", "Category", Kind.TEXT),
                        new Column("unit", "Unit", Kind.TEXT),
                        new Column("qty", "In stock", Kind.QUANTITY),
                        new Column("last_sold_on", "Last sold here", Kind.DATE),
                        new Column("sells_at", "Still sells at", Kind.TEXT)));
        for (QuietItem i : quiet.items()) {
            out.checkpoint();
            table.row(
                    nonNull(i.description()),
                    nonNull(i.code()),
                    nonNull(i.category()),
                    nonNull(i.unit()),
                    new BigDecimal(i.qty()),
                    i.lastSoldOn(),
                    String.join(", ", i.sellsAt()));
        }
        out.note(String.format(
                Locale.ENGLISH,
                "No sale here in the last %d days, since %s. These never count as low stock. A blank Last sold here never"
                        + " sold here.",
                days,
                ScreenExports.day(since)));
        if (quiet.more()) {
            // The total is not counted: the list stops one row past the limit, as the screen's does.
            out.note(String.format(
                    Locale.ENGLISH,
                    "Not selling lately: the %,d items with the most stock are in this file, and there are more.",
                    quiet.items().size()));
        }
    }

    private static String nonNull(String s) {
        return s == null ? "" : s;
    }
}
