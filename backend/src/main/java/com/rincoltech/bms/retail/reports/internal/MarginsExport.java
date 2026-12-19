package com.rincoltech.bms.retail.reports.internal;

import static com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.PROFIT_READ;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.retail.reports.internal.AnalyticsSupport.Window;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Agg;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Dimension;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Order;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on Margins (issue #1243 slice 2, ADR-196): the period and shop on screen. Every item and category of the period by
 * profit, with sales, cost, profit, margin and, for an item, the damage and use and the profit less them (ADR-197); then the
 * items below the margin target. With more than one shop, the items and categories again with each shop's gross profit in its
 * own column and a Total last. Every figure is cost or profit, so the screen and its Export need {@code retail.profit.read}.
 */
@Component
class MarginsExport implements ScreenExport {

    static final String KEY = "retail.export.margins";
    static final String TARGET = "target_bp";

    private final SalesAnalysisRepository repo;
    private final MarginRepository prices;
    private final ReportShops shops;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    MarginsExport(
            SalesAnalysisRepository repo,
            MarginRepository prices,
            ReportShops shops,
            CurrentTenant tenant,
            BusinessClock clock) {
        this.repo = repo;
        this.prices = prices;
        this.shops = shops;
        this.tenant = tenant;
        this.clock = clock;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Margins";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/margins";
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
        return ScreenExports.common(
                List.of(),
                true,
                List.of(new Param(TARGET, "integer", false, "The margin target in basis points; 2000 is 20 percent.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        List<UUID> filter = CurrentPrincipal.require().branchFilter(PROFIT_READ, asked.isEmpty() ? null : asked);
        LocalDate today = clock.today(tenant.profile().timezone());
        Window w = AnalyticsSupport.window(
                ReportParams.date(params, ScreenExports.FROM, null),
                ReportParams.date(params, ScreenExports.TO, null),
                today);
        int target = ReportParams.integer(params, TARGET, 0, 10_000, MarginService.DEFAULT_TARGET_BP);
        Map<UUID, String> names = SalesAnalysisExport.within(shops.visible(PROFIT_READ, asked), filter);
        Map<String, Object> normal = new LinkedHashMap<>();
        if (!asked.isEmpty()) {
            normal.put(
                    ScreenExports.BRANCHES, asked.stream().map(UUID::toString).toList());
        }
        normal.put(ScreenExports.FROM, w.from().toString());
        normal.put(ScreenExports.TO, w.to().toString());
        normal.put(TARGET, target);
        ScreenExports.stamp(
                normal,
                ScreenExports.shopWords(List.copyOf(names.values()), asked.isEmpty()),
                ScreenExports.periodWords(w.from(), w.to(), today),
                today);
        Map<String, Object> scope = new LinkedHashMap<>();
        ReportShops.freeze(scope, filter, names);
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
        List<UUID> filter = ReportShops.branches(run);
        Map<UUID, String> shopNames = ReportShops.shops(run);
        LocalDate from = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.FROM)));
        LocalDate to = LocalDate.parse(String.valueOf(run.params().get(ScreenExports.TO)));
        int target = ((Number) run.params().get(TARGET)).intValue();
        Map<UUID, Long> lost = prices.damageAndUse(filter, from, to);

        List<Agg> items = repo.grouped(Dimension.ITEM, filter, from, to, Order.PROFIT, null, SalesTables.ROWS);
        SalesTables.write(out, "by_item", "Items by profit", "Item", items, true, true, lost);
        SalesTables.byShop(
                out,
                repo,
                Dimension.ITEM,
                Order.PROFIT,
                shopNames,
                from,
                to,
                items,
                "item_by_shop",
                "Item gross profit by shop",
                "Item",
                "Gross profit",
                a -> a.sales() - a.cost());
        List<Agg> categories = repo.grouped(Dimension.CATEGORY, filter, from, to, Order.PROFIT, null, SalesTables.ROWS);
        SalesTables.write(out, "by_category", "Categories by profit", "Category", categories, false, true, null);
        SalesTables.byShop(
                out,
                repo,
                Dimension.CATEGORY,
                Order.PROFIT,
                shopNames,
                from,
                to,
                categories,
                "category_by_shop",
                "Category gross profit by shop",
                "Category",
                "Gross profit",
                a -> a.sales() - a.cost());
        List<Agg> below = repo.grouped(Dimension.ITEM, filter, from, to, Order.MARGIN, target, SalesTables.ROWS);
        SalesTables.write(out, "below_target", "Items below the margin target", "Item", below, true, true, lost);
    }
}
