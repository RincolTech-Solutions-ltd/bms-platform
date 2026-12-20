package com.rincoltech.bms.retail.reports.internal;

import static com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.PROFIT_READ;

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
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.DamageShare;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.DamageShareBranch;
import com.rincoltech.bms.retail.reports.internal.StockHealthApi.DamageShareItem;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Stock health's damage and use share (issue #1316, slice 3d of #1243, ADR-196): the days and shop of the section,
 * read by the same figures as {@code GET /retail/stock-health/damage-share} from the branch filter frozen at the request. Each
 * shop's total, then every item damaged or used in each shop (cut at {@code bms.exports.list-rows} with a note), then, with
 * more than one shop, what was damaged of each item with every shop in its own column and a Total last. The section is for
 * {@code retail.profit.read} only, at the request and again at download, as on screen.
 */
@Component
class DamageShareExport implements ScreenExport {

    static final String KEY = "retail.export.damage_share";

    /** The most item rows in the file; the rest are said in a note (review of #1309). */
    static final int ROWS = 5_000;

    private final StockHealthService service;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int rows;

    DamageShareExport(
            StockHealthService service,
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
        return "Damage and use";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/stock-health";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return PROFIT_READ;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(List.of(), true, List.of());
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        // The screen's own answer: a shop outside the caller's profit read is not found.
        service.requireDamageShops(principal, asked);
        List<UUID> filter = principal.branchFilter(PROFIT_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Window w = StockHealthService.damageWindow(
                ReportParams.date(params, ScreenExports.FROM, null),
                ReportParams.date(params, ScreenExports.TO, null),
                today);
        Map<UUID, String> names = SalesAnalysisExport.within(shops.visible(PROFIT_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, w.from().toString());
        normal.put(ScreenExports.TO, w.to().toString());
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                ScreenExports.periodWords(w.from(), w.to(), today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names, shops.closedOf(PROFIT_READ, names));
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public boolean stillAllowed(Prepared run) {
        return ReportShops.stillCovers(PROFIT_READ, ReportShops.branches(run));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        Window w = new Window(
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM))),
                LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO))));
        DamageShare report = service.damageShareOf(ReportShops.branches(run), w);
        Map<UUID, String> names = ReportShops.shops(run);

        ReportOutput.Table byShop = out.table(
                "by_shop",
                "Damage and use by shop",
                List.of(
                        new Column("shop", "Shop", Kind.TEXT),
                        new Column("base_qty", "Passed through", Kind.QUANTITY),
                        new Column("damaged_qty", "Damaged", Kind.QUANTITY),
                        new Column("damaged_pct", "Damaged share", Kind.BASIS_POINTS),
                        new Column("used_qty", "Used", Kind.QUANTITY),
                        new Column("used_pct", "Used share", Kind.BASIS_POINTS)));
        for (DamageShareBranch b : report.branches()) {
            byShop.row(
                    names.getOrDefault(b.branchId(), ""),
                    new BigDecimal(b.baseQty()),
                    new BigDecimal(b.damagedQty()),
                    bp(b.damagedPct()),
                    new BigDecimal(b.usedQty()),
                    bp(b.usedPct()));
        }

        List<Column> itemColumns = List.of(
                new Column("shop", "Shop", Kind.TEXT),
                new Column("item", "Item", Kind.TEXT),
                new Column("code", "Code", Kind.TEXT),
                new Column("unit", "Unit", Kind.TEXT),
                new Column("opening_qty", "At the start", Kind.QUANTITY),
                new Column("received_qty", "Came in", Kind.QUANTITY),
                new Column("base_qty", "Passed through", Kind.QUANTITY),
                new Column("damaged_qty", "Damaged", Kind.QUANTITY),
                new Column("damaged_pct", "Damaged share", Kind.BASIS_POINTS),
                new Column("used_qty", "Used", Kind.QUANTITY),
                new Column("used_pct", "Used share", Kind.BASIS_POINTS));
        ReportOutput.Table items = out.table("by_item", "Damage and use by item", itemColumns);
        long total = 0;
        int written = 0;
        Set<UUID> withFigures = new HashSet<>();
        for (DamageShareBranch b : report.branches()) {
            withFigures.add(b.branchId());
            for (DamageShareItem i : b.items()) {
                total++;
                if (written >= rows) {
                    continue;
                }
                out.checkpoint();
                items.row(
                        names.getOrDefault(b.branchId(), ""),
                        nonNull(i.description()),
                        nonNull(i.code()),
                        nonNull(i.unit()),
                        new BigDecimal(i.openingQty()),
                        new BigDecimal(i.receivedQty()),
                        new BigDecimal(i.baseQty()),
                        new BigDecimal(i.damagedQty()),
                        bp(i.damagedPct()),
                        new BigDecimal(i.usedQty()),
                        bp(i.usedPct()));
                written++;
            }
        }
        ScreenExports.cutNote(out, "Damage and use by item", written, total);

        // ADR-196 decision 4: what was damaged of each item, a column per shop and a Total last. An item is in one
        // unit, so its row's Total is a quantity of it; there is no Total row, which would add units of different
        // items (review of #1320).
        List<ShopColumns.Shop> columns = ReportShops.columns(run, withFigures);
        if (columns.size() > 1) {
            ShopColumns damaged = new ShopColumns(
                    columns,
                    List.of(new Column("item", "Item", Kind.TEXT), new Column("code", "Code", Kind.TEXT)),
                    "Damaged",
                    Kind.QUANTITY,
                    ShopColumns.HELD_ROWS);
            for (DamageShareBranch b : report.branches()) {
                for (DamageShareItem i : b.items()) {
                    damaged.add(
                            String.valueOf(i.productId()),
                            List.of(nonNull(i.description()), nonNull(i.code())),
                            b.branchId(),
                            new BigDecimal(i.damagedQty()));
                }
            }
            damaged.writeWithoutTotalRow(out, "damaged_by_shop", "Damaged by item and shop");
            out.note("Damaged by item and shop has no Total row: its items are counted in different units.");
        }
        out.note(
                "A share is out of the stock that passed through: the stock at the start plus what came in. A blank share"
                        + " means nothing passed through to compare with.");
    }

    /** A whole percent as basis points (10 percent is 1000), or blank. */
    private static Long bp(Integer pct) {
        return pct == null ? null : pct * 100L;
    }

    private static String nonNull(String s) {
        return s == null ? "" : s;
    }
}
