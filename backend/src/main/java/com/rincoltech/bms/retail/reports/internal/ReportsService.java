package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.ledger.LedgerAccounts;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.BranchTotal;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.CategoryTotal;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.DailyProfit;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.ProfitRow;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.Valuation;
import com.rincoltech.bms.retail.reports.internal.ReportsApi.ValuationRow;
import com.rincoltech.bms.retail.reports.internal.ReportsRepository.DayFigures;
import com.rincoltech.bms.retail.reports.internal.ReportsRepository.Holding;
import com.rincoltech.bms.retail.stock.CreditPeriods;
import com.rincoltech.bms.retail.stock.Quantities;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** FR-RET-09 and FR-RET-10. Amounts are rounded half up once per row and totals are sums of rows. */
@Service
class ReportsService {

    static final String PROFIT_READ = "retail.profit.read";
    static final int MAX_DAYS = 366;

    private final ReportsRepository repo;
    private final ProfitFigures profitFigures;
    private final CreditRecognitionRepository credit;
    private final LedgerAccounts accounts;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    private final Branches places;

    ReportsService(
            ReportsRepository repo,
            ProfitFigures profitFigures,
            CreditRecognitionRepository credit,
            LedgerAccounts accounts,
            CurrentTenant tenant,
            BusinessClock clock,
            Branches places) {
        this.places = places;
        this.repo = repo;
        this.profitFigures = profitFigures;
        this.credit = credit;
        this.accounts = accounts;
        this.tenant = tenant;
        this.clock = clock;
    }

    /**
     * FR-RET-09: per branch and product, quantity times the current cost and the current sell price
     * (ADR-020 decision 6), with branch and overall totals. Where the caller holds {@code
     * retail.profit.read} in a row's branch (ADR-017; review F5), that row and branch also show cost,
     * the inventory account balance and the revaluation difference (decision 8). The overall value
     * at cost shows only when cost shows for every reported branch. With {@code retail.cost.read} alone (ADR-247) a branch
     * shows the buying price and the value at cost, and nothing worked out from the selling price or the ledger.
     */
    @Transactional(readOnly = true)
    Valuation valuation(List<UUID> branchIds, LocalDate asOf, boolean includeClosed) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> filter = principal.branchFilter("retail.stock.read", branchIds);
        LocalDate today = clock.today(tenant.profile().timezone());
        if (asOf != null && asOf.isAfter(today)) {
            throw ApiException.validation(
                    List.of(new FieldProblem("as_of", "invalid", "A valuation cannot be dated in the future.")));
        }
        return valuationOf(filter, asOf, today, ValuationSight.of(principal), includeClosed);
    }

    /**
     * What a valuation shows its reader (ADR-055, ADR-247): the buying price and the value at cost in the branches of {@code
     * costIn}; the value at the selling price, the expected profit and the inventory account in those of {@code profitIn}; the
     * selling price when {@code sellPrice}; and the totals over every branch only when {@code costRead} or {@code profitRead}
     * says the right is held somewhere. The Export (issue #1311) freezes it at the request and checks it again at download.
     */
    record ValuationSight(
            java.util.function.Predicate<UUID> costIn,
            java.util.function.Predicate<UUID> profitIn,
            boolean sellPrice,
            boolean costRead,
            boolean profitRead) {

        static ValuationSight of(Principal principal) {
            return new ValuationSight(
                    branch -> costVisible(principal, branch),
                    branch -> principal.may(PROFIT_READ, branch),
                    sellPriceVisible(principal),
                    costVisible(principal),
                    principal.hasPermission(PROFIT_READ));
        }
    }

    /** ADR-247: the buying price alone, for a person who sees selling prices; as RetailCatalogue.maySeeCost has it. */
    static final String COST_READ = "retail.cost.read";

    /** Whether the reader sees the buying price and the value at cost somewhere (ADR-247). */
    static boolean costVisible(Principal principal) {
        return principal.hasPermission(PROFIT_READ)
                || (principal.hasPermission(COST_READ) && sellPriceVisible(principal));
    }

    /** Whether the reader sees them in this branch (ADR-247). */
    static boolean costVisible(Principal principal, UUID branch) {
        return principal.may(PROFIT_READ, branch) || (principal.may(COST_READ, branch) && sellPriceVisible(principal));
    }

    /** ADR-055: a storekeeper sees no selling price; whoever sells, oversees selling, sets prices or sees profit does. */
    static boolean sellPriceVisible(Principal principal) {
        return principal.hasPermission("retail.sale.create")
                || principal.hasPermission("retail.price.edit")
                || principal.hasPermission("retail.sale.all_sellers")
                || principal.hasPermission(PROFIT_READ);
    }

    /**
     * FR-RET-09 for the branches {@code filter} (null for every branch), as {@code sight} lets its reader see it. A closed branch
     * is left out unless {@code includeClosed} (ADR-041 amendment of 2026-12-26, issue #1582): its stock stays recorded on it,
     * and {@code closed_branches} says how many in scope hold stock and were left out, as My stock counts them. For a past
     * {@code asOf} only the branches already closed on that day are left out.
     */
    @Transactional(readOnly = true)
    Valuation valuationOf(
            List<UUID> filter, LocalDate asOf, LocalDate today, ValuationSight sight, boolean includeClosed) {
        Map<UUID, Branches.Branch> named = branchesById();
        List<UUID> asked = filter;
        if (!includeClosed) {
            // A past day's stock is that of the shops open at its end: a later closing does not rewrite it.
            filter = asOf == null || !asOf.isBefore(today)
                    ? places.withoutClosed(filter)
                    : places.withoutClosed(
                            filter,
                            asOf.plusDays(1)
                                    .atStartOfDay(tenant.profile().timezone())
                                    .toInstant());
        }
        Set<UUID> leftOut = new LinkedHashSet<>();
        List<ValuationRow> rows = new ArrayList<>();
        Map<UUID, long[]> byBranch = new LinkedHashMap<>();
        // Per category: sales (profit-visible rows only), cost (cost-visible rows only) and whether every row's is
        // visible.
        Map<UUID, CategoryAcc> byCategory = new LinkedHashMap<>();
        for (Holding h : repo.holdings(asked, asOf)) {
            if (filter != asked && !filter.contains(h.branchId())) {
                leftOut.add(h.branchId());
                continue;
            }
            boolean cost = sight.costIn().test(h.branchId());
            boolean profit = sight.profitIn().test(h.branchId());
            long[] t = byBranch.computeIfAbsent(h.branchId(), b -> new long[2]);
            Long expected;
            Long atCost;
            try {
                expected = Quantities.value(h.qty(), h.sellMinor());
                atCost = Quantities.value(h.qty(), h.costMinor());
            } catch (ArithmeticException e) {
                // Review F7: one row too large to value leaves the report working for the others; it
                // is flagged and left out of the totals.
                expected = null;
                atCost = null;
            }
            CategoryAcc c = byCategory.computeIfAbsent(h.categoryId(), id -> new CategoryAcc(h.category()));
            if (expected != null) {
                t[0] = Math.addExact(t[0], expected);
                t[1] = Math.addExact(t[1], atCost);
                if (profit) {
                    c.sales = Math.addExact(c.sales, expected);
                }
                if (cost) {
                    c.cost = Math.addExact(c.cost, atCost);
                }
            }
            c.costEverywhere &= cost;
            c.profitEverywhere &= profit;
            rows.add(new ValuationRow(
                    h.branchId(),
                    h.productId(),
                    h.code(),
                    h.description(),
                    h.categoryId(),
                    h.category(),
                    h.unit(),
                    Quantities.format(h.qty()),
                    h.qty().signum() < 0,
                    // ADR-055: a storekeeper sees no selling price.
                    sight.sellPrice() ? h.sellMinor() : null,
                    // ADR-055: the value of the stock, even at the selling price, is the owner's figure.
                    profit ? expected : null,
                    expected == null,
                    cost ? h.costMinor() : null,
                    cost ? atCost : null,
                    profit && expected != null ? Math.subtractExact(expected, atCost) : null,
                    profit && expected != null ? basisPoints(Math.subtractExact(expected, atCost), atCost) : null));
        }
        Map<UUID, Long> inventory =
                sight.profitRead() ? accounts.balanceByBranch("inventory", asOf == null ? today : asOf) : Map.of();
        // Review F3: a branch that holds no stock but whose inventory account is not zero is reported
        // too, with value at cost 0, so its revaluation difference is not hidden.
        Set<UUID> reported = new LinkedHashSet<>(byBranch.keySet());
        List<UUID> counted = filter;
        inventory.entrySet().stream()
                .filter(e -> e.getValue() != 0
                        && (counted == null || counted.contains(e.getKey()))
                        && sight.profitIn().test(e.getKey()))
                .map(Map.Entry::getKey)
                .sorted()
                .forEach(reported::add);
        // Issue #1582: each branch is named here, so a closed branch (ADR-041) shown with include_closed is not a blank
        // row.
        List<BranchTotal> branches = new ArrayList<>();
        long expectedTotal = 0;
        long atCostTotal = 0;
        boolean costEverywhere = true;
        boolean profitEverywhere = true;
        for (UUID branch : reported) {
            boolean cost = sight.costIn().test(branch);
            boolean profit = sight.profitIn().test(branch);
            costEverywhere &= cost;
            profitEverywhere &= profit;
            long[] t = byBranch.getOrDefault(branch, new long[2]);
            expectedTotal = Math.addExact(expectedTotal, t[0]);
            atCostTotal = Math.addExact(atCostTotal, t[1]);
            long account = inventory.getOrDefault(branch, 0L);
            Branches.Branch place = named.get(branch);
            branches.add(new BranchTotal(
                    branch,
                    place == null ? null : place.name(),
                    place == null ? null : place.code(),
                    place != null && !place.active(),
                    profit ? t[0] : null,
                    cost ? t[1] : null,
                    profit ? account : null,
                    profit ? Math.subtractExact(t[1], account) : null,
                    profit ? Math.subtractExact(t[0], t[1]) : null,
                    profit ? basisPoints(Math.subtractExact(t[0], t[1]), t[1]) : null));
        }
        boolean costTotal = costEverywhere && sight.costRead();
        boolean profitTotal = profitEverywhere && sight.profitRead();
        List<CategoryTotal> categories = new ArrayList<>();
        byCategory.entrySet().stream()
                .sorted(Comparator.comparing(e -> e.getValue().name.toLowerCase(Locale.ROOT)))
                .forEach(e -> {
                    CategoryAcc c = e.getValue();
                    boolean cost = c.costEverywhere && sight.costRead();
                    boolean profit = c.profitEverywhere && sight.profitRead();
                    categories.add(new CategoryTotal(
                            e.getKey(),
                            c.name,
                            profit ? c.sales : null,
                            cost ? c.cost : null,
                            profit ? Math.subtractExact(c.sales, c.cost) : null,
                            profit ? basisPoints(Math.subtractExact(c.sales, c.cost), c.cost) : null));
                });
        return new Valuation(
                asOf == null ? today : asOf,
                tenant.profile().currency(),
                rows,
                branches,
                categories,
                profitTotal ? expectedTotal : null,
                costTotal ? atCostTotal : null,
                profitTotal ? Math.subtractExact(expectedTotal, atCostTotal) : null,
                profitTotal ? basisPoints(Math.subtractExact(expectedTotal, atCostTotal), atCostTotal) : null,
                places.cover(filter),
                leftOut.size());
    }

    /** Every branch of the tenant, closed ones too, by id (issue #1582). */
    private Map<UUID, Branches.Branch> branchesById() {
        Map<UUID, Branches.Branch> byId = new LinkedHashMap<>();
        places.all().forEach(b -> byId.put(b.id(), b));
        return byId;
    }

    private static final class CategoryAcc {
        final String name;
        long sales;
        long cost;
        boolean costEverywhere = true;
        boolean profitEverywhere = true;

        CategoryAcc(String name) {
            this.name = name;
        }
    }

    /**
     * Profit over cost in basis points, half up; null when the cost is not above zero, where a
     * percentage over cost has no meaning.
     */
    static Long basisPoints(long profit, long cost) {
        if (cost <= 0) {
            return null;
        }
        return BigDecimal.valueOf(profit)
                .multiply(BigDecimal.valueOf(10_000))
                .divide(BigDecimal.valueOf(cost), 0, RoundingMode.HALF_UP)
                .longValueExact();
    }

    /** FR-RET-10: sale lines less their cost snapshots less usage and damage at cost, per branch and day. */
    @Transactional(readOnly = true)
    DailyProfit dailyProfit(List<UUID> branchIds, LocalDate from, LocalDate to) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> filter = principal.branchFilter(PROFIT_READ, branchIds);
        LocalDate today = clock.today(tenant.profile().timezone());
        LocalDate end = to == null ? today : to;
        LocalDate start = from == null ? end.minusDays(29) : from;
        if (start.isAfter(end) || ChronoUnit.DAYS.between(start, end) >= MAX_DAYS) {
            throw ApiException.validation(List.of(
                    new FieldProblem("from", "invalid", "from must be on or before to, at most 366 days apart.")));
        }
        return dailyProfitOf(filter, start, end, today);
    }

    /**
     * The daily profit of the branches {@code filter} (null for every branch), for days already checked, as of the business
     * day {@code today}. It reads no principal, so the Export's job (issue #1311, ADR-196) gets the same figures as the screen
     * from the branch filter frozen at the request.
     */
    @Transactional(readOnly = true)
    DailyProfit dailyProfitOf(List<UUID> filter, LocalDate start, LocalDate end, LocalDate today) {
        Map<String, long[]> days = new java.util.TreeMap<>();
        Map<String, UUID> branchOf = new LinkedHashMap<>();
        Map<String, LocalDate> dateOf = new LinkedHashMap<>();
        // ADR-043: with credit sales counted when the buyer pays, the figures are the money received, and Sold
        // (everything
        // sold, credit included) comes beside them.
        // The when-paid layout (Sold, Received, On credit) is for a report that holds days from the start on, or a
        // credit sale that counts
        // when the buyer pays (a backdated sale entered after the start is dated before it). Any other report, such as
        // a month before the
        // start, reads exactly as it did for a tenant that never switched, so a historical report is not relabelled.
        CreditPeriods periods = profitFigures.periods();
        LocalDate startsOn = periods.from();
        boolean onPayment = startsOn != null
                && !startsOn.isAfter(today)
                && (!end.isBefore(startsOn) || credit.countedSaleDatedIn(filter, start, end, periods));
        Map<String, Long> sold = new java.util.TreeMap<>();
        for (DayFigures d : profitFigures.daily(filter, start, end)) {
            long[] f = figures(days, branchOf, dateOf, d.branchId(), d.date());
            f[0] = d.sales();
            f[1] = d.costOfSales();
            f[2] = d.usageCost();
            f[4] = d.badDebt();
        }
        // Received is money recorded as collected, by any method (ADR-043), on the day it was entered: sales paid at
        // the sale, and
        // every payment recorded on a credit sale in the window,
        // whatever the sale's date and whether it counts when the buyer pays, imported ones included. It is a cash
        // figure and not a
        // profit basis. The profit leg is separate: the profit counted at the sale for credit made before the rule
        // started is shown
        // for information (net of returns) and is never subtracted from Received.
        Map<String, Long> received = new java.util.TreeMap<>();
        Map<String, Long> atSale = new java.util.TreeMap<>();
        if (onPayment) {
            for (DayFigures d : repo.daily(filter, start, end)) {
                figures(days, branchOf, dateOf, d.branchId(), d.date());
                sold.put(d.date() + "|" + d.branchId(), d.sales());
            }
            for (DayFigures d : credit.cashSalesEntered(filter, start, end)) {
                figures(days, branchOf, dateOf, d.branchId(), d.date());
                received.merge(d.date() + "|" + d.branchId(), d.sales(), Long::sum);
            }
            for (DayFigures d : credit.collections(filter, start, end)) {
                figures(days, branchOf, dateOf, d.branchId(), d.date());
                received.merge(d.date() + "|" + d.branchId(), d.sales(), Long::sum);
            }
            CreditPeriods everyCredit = new CreditPeriods(LocalDate.of(1970, 1, 1), periods.zone());
            for (DayFigures d : repo.daily(filter, start, end, periods)) {
                atSale.merge(d.date() + "|" + d.branchId(), d.sales() - d.costOfSales(), Long::sum);
            }
            for (DayFigures d : repo.daily(filter, start, end, everyCredit)) {
                atSale.merge(d.date() + "|" + d.branchId(), d.costOfSales() - d.sales(), Long::sum);
            }
        }
        for (ReportsRepository.Difference d : repo.stocktakeDifferences(filter, start, end)) {
            long[] f = figures(days, branchOf, dateOf, d.branchId(), d.date());
            long value = Quantities.value(d.qty().abs(), d.costMinor());
            f[3] = Math.addExact(f[3], d.qty().signum() < 0 ? -value : value);
        }
        List<ProfitRow> rows = new ArrayList<>();
        long sales = 0;
        long costOfSales = 0;
        long usage = 0;
        long difference = 0;
        long badDebt = 0;
        long soldTotal = 0;
        long atSaleTotal = 0;
        long receivedTotal = 0;
        Map<UUID, Branches.Branch> named = branchesById();
        for (Map.Entry<String, long[]> e : days.entrySet()) {
            long[] f = e.getValue();
            long gross = Math.subtractExact(f[0], f[1]);
            Branches.Branch place = named.get(branchOf.get(e.getKey()));
            rows.add(new ProfitRow(
                    branchOf.get(e.getKey()),
                    place == null ? null : place.name(),
                    place == null ? null : place.code(),
                    dateOf.get(e.getKey()),
                    f[0],
                    f[1],
                    gross,
                    f[2],
                    f[4],
                    f[3],
                    Math.subtractExact(Math.addExact(Math.subtractExact(gross, f[2]), f[3]), f[4]),
                    onPayment ? sold.getOrDefault(e.getKey(), 0L) : null,
                    onPayment ? received.getOrDefault(e.getKey(), 0L) : null,
                    onPayment ? atSale.getOrDefault(e.getKey(), 0L) : null));
            soldTotal = Math.addExact(soldTotal, sold.getOrDefault(e.getKey(), 0L));
            atSaleTotal = Math.addExact(atSaleTotal, atSale.getOrDefault(e.getKey(), 0L));
            receivedTotal = Math.addExact(receivedTotal, received.getOrDefault(e.getKey(), 0L));
            sales = Math.addExact(sales, f[0]);
            costOfSales = Math.addExact(costOfSales, f[1]);
            usage = Math.addExact(usage, f[2]);
            difference = Math.addExact(difference, f[3]);
            badDebt = Math.addExact(badDebt, f[4]);
        }
        return new DailyProfit(
                start,
                end,
                tenant.profile().currency(),
                rows,
                sales,
                costOfSales,
                usage,
                badDebt,
                difference,
                Math.subtractExact(
                        Math.addExact(Math.subtractExact(Math.subtractExact(sales, costOfSales), usage), difference),
                        badDebt),
                onPayment ? RetailCapabilities.ON_PAYMENT : RetailCapabilities.ON_SALE,
                onPayment ? soldTotal : null,
                onPayment ? credit.onCredit(filter, periods)[0] : null,
                startsOn,
                onPayment ? receivedTotal : null,
                onPayment ? atSaleTotal : null,
                repo.soldWithoutCost(filter, start, end),
                places.cover(filter));
    }

    /** One row of sales, cost of sales, usage, stock-take difference and bad debt per day then branch (hex order, as the database sorts uuids). */
    private static long[] figures(
            Map<String, long[]> days,
            Map<String, UUID> branchOf,
            Map<String, LocalDate> dateOf,
            UUID branch,
            LocalDate date) {
        String key = date + "|" + branch;
        branchOf.putIfAbsent(key, branch);
        dateOf.putIfAbsent(key, date);
        return days.computeIfAbsent(key, k -> new long[5]);
    }
}
