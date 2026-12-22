package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.catalogue.PricesToCheck;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Finding;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Line;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Report;
import com.rincoltech.bms.retail.leakage.internal.LeakageApi.WriteUp;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BankedDay;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CategoryProfit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ProfitPeriod;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShopSales;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Window;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Input;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Names;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.PriceGap;
import com.rincoltech.bms.retail.reports.NetSales;
import com.rincoltech.bms.retail.reports.ShopDayCash;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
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
 * Where money is leaking (issue #1152, ADR-195): runs the queries of {@link LeakageRepository} for the shops the caller may
 * read profit for, the rules of {@link LeakageRules} over them, and words the findings with the real names for the owner.
 * The windows end today on the business's clock: the last 28 days and the 56 before.
 */
@Service
class LeakageService {

    static final String PROFIT_READ = "retail.profit.read";

    /** ADR-055: only a holder of this in every shop covered may read colleagues' figures. */
    static final String ALL_SELLERS = "retail.sale.all_sellers";

    /** At most this many findings are listed; the rest are smaller than every one shown. */
    static final int MAX_FINDINGS = 20;

    /** The write-up covers the top three. */
    static final int TOP = 3;

    private final LeakageRepository repo;
    private final NetSales netSales;
    private final ObjectProvider<ShopDayCash> cashBook;
    private final PricesToCheck prices;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    LeakageService(
            LeakageRepository repo,
            NetSales netSales,
            ObjectProvider<ShopDayCash> cashBook,
            PricesToCheck prices,
            CurrentTenant tenant,
            BusinessClock clock) {
        this.repo = repo;
        this.netSales = netSales;
        this.cashBook = cashBook;
        this.prices = prices;
        this.tenant = tenant;
        this.clock = clock;
    }

    /** The findings worded for the owner, with the drafts and names behind them for the weekly message. */
    record Computed(Report report, List<Draft> drafts, Map<UUID, String> shops, Map<UUID, String> sellers) {}

    /**
     * For a request: the caller's own scope of {@code retail.profit.read} (ADR-017). A caller who sees only their own
     * figures (no {@code retail.sale.all_sellers} in every shop covered, ADR-055) gets no seller finding, so a colleague is
     * never named next to a discount, a late void or a short day.
     */
    @Transactional(readOnly = true)
    Computed forCaller(List<UUID> branchIds) {
        Principal p = CurrentPrincipal.require();
        List<UUID> filter = p.branchFilter(PROFIT_READ, branchIds);
        return compute(filter, everySeller(p, filter));
    }

    /** Whether the caller may read every seller's figures in all the shops of {@code filter} (null: every shop). */
    static boolean everySeller(Principal p, List<UUID> filter) {
        return p.scopeOf(ALL_SELLERS)
                .map(s -> s.all() || (filter != null && filter.stream().allMatch(s::covers)))
                .orElse(false);
    }

    /** For the weekly note: the whole business, in the job's own transaction for the bound tenant. */
    Computed forBusiness() {
        return compute(null, true);
    }

    /** Explain this asks for at most this many days, both ends counted, as the analytics reports do. */
    static final int EXPLAIN_MAX_DAYS = 366;

    /**
     * The facts of Explain this (ADR-195) for the caller's scope of {@code retail.profit.read}: the period (by default this
     * month to today; a {@code to} after today is read as today, so the period before is never set against days still to come), the
     * period of the same length just before it, and the category whose profit moved most. Read in this transaction; the words come after it, in {@link ProfitExplainer}.
     */
    @Transactional(readOnly = true)
    ProfitExplainer.Facts profitFacts(LocalDate from, LocalDate to, List<UUID> branchIds) {
        List<UUID> filter = CurrentPrincipal.require().branchFilter(PROFIT_READ, branchIds);
        LocalDate today = clock.today(tenant.profile().timezone());
        // A phone whose date runs ahead of the business clock near midnight asks for tomorrow: read it as today.
        LocalDate end = to == null || to.isAfter(today) ? today : to;
        LocalDate start = from == null ? end.withDayOfMonth(1) : from;
        if (start.isAfter(end) || ChronoUnit.DAYS.between(start, end) >= EXPLAIN_MAX_DAYS) {
            throw ApiException.validation(List.of(
                    new FieldProblem("from", "invalid", "from must be on or before to, at most 366 days apart.")));
        }
        long days = ChronoUnit.DAYS.between(start, end) + 1;
        LocalDate previousFrom = start.minusDays(days);
        LocalDate previousTo = start.minusDays(1);
        String currency = tenant.profile().currency();
        if (filter != null && filter.isEmpty()) {
            return new ProfitExplainer.Facts(
                    start, end, previousFrom, previousTo, currency, ProfitPeriod.NONE, ProfitPeriod.NONE, null);
        }
        List<CategoryProfit> movers =
                movers(netSales.categories(filter, start, end), netSales.categories(filter, previousFrom, previousTo));
        CategoryProfit mover = movers.isEmpty() ? null : movers.getFirst();
        boolean tied = movers.size() > 1 && moved(movers.get(1)) == moved(mover);
        return new ProfitExplainer.Facts(
                start,
                end,
                previousFrom,
                previousTo,
                currency,
                repo.profitPeriod(start, end, filter, netSales.total(filter, start, end)),
                repo.profitPeriod(previousFrom, previousTo, filter, netSales.total(filter, previousFrom, previousTo)),
                mover,
                tied);
    }

    private static long moved(CategoryProfit c) {
        return Math.abs(c.now() - c.before());
    }

    /** Every category whose profit changed, the one that moved most first, then by name. */
    static List<CategoryProfit> movers(List<NetSales.Category> now, List<NetSales.Category> before) {
        Map<UUID, CategoryProfit> by = new LinkedHashMap<>();
        now.forEach(c -> by.put(c.id(), new CategoryProfit(c.name(), c.profitMinor(), 0)));
        before.forEach(c -> by.merge(
                c.id(),
                new CategoryProfit(c.name(), 0, c.profitMinor()),
                (a, b) -> new CategoryProfit(a.category(), a.now(), b.before())));
        return by.values().stream()
                .filter(c -> c.category() != null && c.now() != c.before())
                .sorted(Comparator.comparingLong((CategoryProfit c) -> -Math.abs(c.now() - c.before()))
                        .thenComparing(CategoryProfit::category))
                .toList();
    }

    /** The banked days of each shop from the cash book, today included: what is banked today may be for the days before. */
    private List<BankedDay> bankedDays(List<UUID> branchIds, LocalDate from, LocalDate today) {
        ShopDayCash cash = cashBook.getIfAvailable();
        if (cash == null) {
            return List.of();
        }
        List<BankedDay> out = new ArrayList<>();
        for (UUID branch : branchIds) {
            cash.banked(branch, from, today)
                    .forEach((day, d) -> out.add(new BankedDay(
                            branch,
                            day,
                            d.expectedMinor(),
                            d.bankedMinor(),
                            d.imported(),
                            d.toleranceMinor(),
                            d.withdrawnMinor())));
        }
        return out;
    }

    private Computed compute(List<UUID> filter, boolean everySeller) {
        ZoneId zone = tenant.profile().timezone();
        LocalDate today = clock.today(zone);
        LocalDate recentFrom = today.minusDays(27);
        Window w = new Window(recentFrom.minusDays(56), recentFrom, today, filter);
        String currency = tenant.profile().currency();
        if (filter != null && filter.isEmpty()) {
            return new Computed(
                    new Report(recentFrom, today, w.baseFrom(), w.baseTo(), currency, List.of(), rules(List.of())),
                    List.of(),
                    Map.of(),
                    Map.of());
        }
        List<ShopSales> sales = repo.shopSales(w);
        // Credit buyers and item prices are the whole business's: only a caller over every shop sees them.
        Map<UUID, BigDecimal> qty = filter == null ? repo.recentQty(w) : Map.of();
        List<PriceGap> gaps = (filter == null ? prices.list() : List.<PricesToCheck.Item>of())
                .stream()
                        .filter(i -> qty.containsKey(i.productId()))
                        .map(i -> new PriceGap(
                                i.description(), i.reason(), i.sellMinor(), i.floorMinor(), qty.get(i.productId())))
                        .toList();
        Input in = new Input(
                currency,
                sales,
                repo.expenseCategories(w),
                repo.largeExpenses(w, LeakageRules.OUTLIER_TIMES, LeakageRules.OUTLIER_FEWEST),
                repo.smallExpenses(w),
                repo.sellers(w),
                repo.lateVoids(w, zone, LeakageRules.LATE_VOID_MINUTES),
                repo.returns(w, zone),
                bankedDays(filter == null ? List.copyOf(repo.branchNames().keySet()) : filter, w.baseFrom(), today),
                recentFrom,
                repo.usage(w),
                repo.countShorts(w, zone, LeakageRules.COUNT_FEWEST),
                repo.belowZero(w, zone, LeakageRules.BELOW_ZERO_FEWEST),
                repo.overdue(w),
                repo.creditFlow(w),
                filter == null ? repo.overLimit() : null,
                repo.belowFloor(w),
                gaps);
        List<Draft> drafts = LeakageRules.findings(in);
        if (!everySeller) {
            drafts = drafts.stream().filter(d -> d.sellerId() == null).toList();
        }
        if (drafts.size() > MAX_FINDINGS) {
            drafts = drafts.subList(0, MAX_FINDINGS);
        }
        Map<UUID, String> shops = repo.branchNames();
        Map<UUID, String> sellers = repo.staffNames();
        Names names = real(shops, sellers);
        long recentSales = sales.stream().mapToLong(ShopSales::recent).sum();
        List<Finding> findings = drafts.stream()
                .map(d -> new Finding(
                        d.kind(),
                        d.area(),
                        LeakageRules.severity(d.impactMinor(), recentSales),
                        d.impactMinor(),
                        d.words().apply(names),
                        d.link(),
                        d.branchId(),
                        d.opens() == null
                                ? null
                                : d.opens().stream()
                                        .map(o -> new LeakageApi.Open(o.label().apply(names), o.link()))
                                        .toList()))
                .toList();
        Report report = new Report(recentFrom, today, w.baseFrom(), w.baseTo(), currency, findings, rules(findings));
        return new Computed(report, drafts, shops, sellers);
    }

    /** The top findings in the rules' own words, each with what to do next. No AI is asked (ADR-212). */
    static WriteUp rules(List<Finding> findings) {
        return new WriteUp(findings.stream()
                .limit(TOP)
                .map(f -> new Line(
                        (f.sentence() + " " + LeakageRules.nextStep(f.kind())).strip(), f.link(), f.kind(), f.opens()))
                .toList());
    }

    /** The names an owner reads: the shop's and the person's own. */
    static Names real(Map<UUID, String> shops, Map<UUID, String> sellers) {
        return new Names() {
            @Override
            public String shop(UUID branchId) {
                return branchId == null ? "All shops" : shops.getOrDefault(branchId, "A shop");
            }

            @Override
            public String seller(UUID userId) {
                return sellers.getOrDefault(userId, "a person");
            }
        };
    }
}
