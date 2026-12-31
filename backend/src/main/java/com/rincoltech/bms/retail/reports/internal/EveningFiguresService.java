package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.retail.reports.DailyProfits;
import com.rincoltech.bms.retail.reports.EveningFigures;
import com.rincoltech.bms.retail.reports.SalesPace;
import com.rincoltech.bms.retail.reports.ShopDayCash;
import com.rincoltech.bms.retail.reports.internal.ControlsRepository.Event;
import com.rincoltech.bms.retail.reports.internal.ControlsRepository.Window;
import com.rincoltech.bms.retail.reports.internal.DashboardRepository.MethodSales;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Dimension;
import com.rincoltech.bms.retail.reports.internal.SalesAnalysisRepository.Order;
import com.rincoltech.bms.retail.stock.LowStockRule;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@link EveningFigures} (issue #1144, ADR-170): each part read by the query of the screen that shows it. No principal is read
 * and no permission applied; the evening report's own checks come first.
 */
@Service
class EveningFiguresService implements EveningFigures {

    private final DashboardRepository dashboard;
    private final SalesAnalysisRepository analysis;
    private final SalesPace pace;
    private final CreditRepository credit;
    private final ControlsRepository controls;
    private final HomeRepository home;
    private final DailyProfits profits;
    private final ObjectProvider<ShopDayCash> cash;
    private final CurrentTenant tenant;
    private final RetailCapabilities capabilities;

    EveningFiguresService(
            DashboardRepository dashboard,
            SalesAnalysisRepository analysis,
            SalesPace pace,
            CreditRepository credit,
            ControlsRepository controls,
            HomeRepository home,
            DailyProfits profits,
            ObjectProvider<ShopDayCash> cash,
            CurrentTenant tenant,
            RetailCapabilities capabilities) {
        this.dashboard = dashboard;
        this.analysis = analysis;
        this.pace = pace;
        this.credit = credit;
        this.controls = controls;
        this.home = home;
        this.profits = profits;
        this.cash = cash;
        this.tenant = tenant;
        this.capabilities = capabilities;
    }

    @Override
    @Transactional(readOnly = true)
    public List<Shop> shops() {
        return home.shops(null).stream().map(s -> new Shop(s.id(), s.name())).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public Day day(List<UUID> branchIds, LocalDate date) {
        List<Shop> shops = branchIds == null
                ? shops()
                : shops().stream().filter(s -> branchIds.contains(s.id())).toList();
        List<UUID> ids = shops.stream().map(Shop::id).toList();
        Map<UUID, long[]> byMethod = new LinkedHashMap<>(); // cash, mobile money, credit, other, sales, count
        for (MethodSales m : dashboard.salesByMethod(ids, date)) {
            long[] f = byMethod.computeIfAbsent(m.branchId(), k -> new long[6]);
            int at = switch (m.method() == null ? "" : m.method()) {
                case "cash" -> 0;
                case "mobile_money" -> 1;
                case "credit" -> 2;
                default -> 3;
            };
            f[at] = Math.addExact(f[at], m.sales());
            f[4] = Math.addExact(f[4], m.sales());
            f[5] += m.saleCount();
        }
        ShopDayCash cashBook = cash.getIfAvailable(() -> (branch, day) -> ShopDayCash.Cash.NONE);
        List<ShopDay> days = new ArrayList<>();
        for (Shop s : shops) {
            long[] f = byMethod.getOrDefault(s.id(), new long[6]);
            days.add(new ShopDay(
                    s.id(),
                    s.name(),
                    f[4],
                    f[5],
                    f[0],
                    f[1],
                    f[2],
                    f[3],
                    profits.profitMinor(s.id(), date),
                    cashBook.of(s.id(), date)));
        }
        if (ids.isEmpty()) {
            return new Day(
                    date,
                    tenant.profile().currency(),
                    days,
                    List.of(),
                    List.of(),
                    List.of(),
                    List.of(),
                    List.of(),
                    List.of());
        }
        Map<UUID, String> names = new LinkedHashMap<>();
        shops.forEach(s -> names.put(s.id(), s.name()));
        List<Item> top = analysis.grouped(Dimension.ITEM, ids, date, date, Order.SALES, null, TOP).stream()
                .filter(a -> a.sales() > 0)
                .map(a -> new Item(a.label(), a.unit(), Quantities.format(a.qty()), a.sales()))
                .toList();
        // The one run-out calculation (SalesPace), which the reorder brain of issue #1150 reads too.
        List<RunningOut> runningOut = pace.pace(ids, date, LowStockRule.PACE_DAYS, RUN_OUT_DAYS, TOP).stream()
                .map(p -> new RunningOut(
                        names.getOrDefault(p.branchId(), ""),
                        p.description(),
                        p.unit(),
                        Quantities.format(p.qty().max(BigDecimal.ZERO)),
                        daysLeft(p)))
                .toList();
        List<Owing> owing = credit.buyers(ids, date, TOP).stream()
                .map(b -> new Owing(
                        b.name(),
                        b.buckets().owed(),
                        b.buckets().owed() - b.buckets().notDue(),
                        b.oldestDays()))
                .toList();
        List<Seller> sellers = analysis.grouped(Dimension.SELLER, ids, date, date, Order.SALES, null, 50).stream()
                .filter(a -> a.sales() != 0 || a.saleCount() > 0)
                .map(a -> new Seller(a.label() == null ? "Someone" : a.label(), a.sales(), a.saleCount()))
                .toList();
        ZoneId zone = tenant.profile().timezone();
        Window window = new Window(date, date, zone, ids, 0, null, null, null);
        List<Cancel> cancels = new ArrayList<>();
        for (Event e : controls.events("cancelled_sales", window, 0, CANCELS)) {
            cancels.add(cancel("cancelled", e));
        }
        for (Event e : controls.events("returns", window, 0, CANCELS)) {
            cancels.add(cancel("returned", e));
        }
        cancels.sort(Comparator.comparing(Cancel::at).reversed());
        List<SoldAtList> soldAtLists = analysis.soldAs(ids, date, date).stream()
                .filter(a -> a.id() != null && a.sales() > 0)
                .map(a -> new SoldAtList(a.label(), a.sales()))
                .toList();
        return new Day(date, tenant.profile().currency(), days, top, runningOut, owing, sellers, cancels, soldAtLists);
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, Long> salesUntil(List<UUID> branchIds, LocalDate date, LocalTime until) {
        List<UUID> ids = shops().stream()
                .map(Shop::id)
                .filter(id -> branchIds == null || branchIds.contains(id))
                .toList();
        return dashboard.salesUntil(ids, date, until, tenant.profile().timezone());
    }

    @Override
    @Transactional(readOnly = true)
    public boolean creditWhenPaid(LocalDate date) {
        return RetailCapabilities.ON_PAYMENT.equals(capabilities.creditRecognitionOn(date));
    }

    /** Whole days the stock lasts at the pace of the window, rounded down; negative stock counts as none. */
    static int daysLeft(SalesPace.ItemPace p) {
        return SalesPace.daysLeft(p.qty(), p.sold(), LowStockRule.PACE_DAYS);
    }

    private static Cancel cancel(String kind, Event e) {
        return new Cancel(
                kind, e.saleNo(), e.branchName(), e.at(), e.approverName(), e.userName(), e.reason(), e.valueMinor());
    }
}
