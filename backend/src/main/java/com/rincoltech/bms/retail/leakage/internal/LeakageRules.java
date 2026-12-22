package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowFloor;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowZero;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CountShort;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CreditFlow;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ExpenseCategory;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.LargeExpense;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.OverLimit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Overdue;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SellerDay;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SellerFigures;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShopSales;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShortDay;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SmallExpenses;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Usage;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Window2;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

/**
 * The fixed rules of Where money is leaking (issue #1152, ADR-195), over the aggregates of {@link LeakageRepository}. A
 * pure function of its input: no clock, no database, no principal, so every rule is tested on planted figures. Each rule
 * sets a shop's last 4 weeks against its own normal (the 8 weeks before, scaled by how sales moved; for a seller, the
 * other sellers of the same shop over the 12 weeks, or the seller's own 8 weeks in a shop with one seller), and stays
 * quiet under a floor of money so a small shop is not told about small change. The words state facts and figures only:
 * never a judgement of a person.
 */
final class LeakageRules {

    /** No finding is worth less than this (minor units; UGX 20,000). */
    static final long MIN_MINOR = 20_000;

    static final int LATE_VOID_MINUTES = 30;
    static final int OUTLIER_TIMES = 3;
    static final int OUTLIER_FEWEST = 5;
    static final int SMALL_FEWEST = 8;
    static final int SELLER_FEWEST_SALES = 10;
    static final int SELLER_FEWEST_EVENTS = 3;
    static final int COUNT_FEWEST = 2;
    static final int BELOW_ZERO_FEWEST = 3;
    static final int ITEMS_PER_SHOP = 3;

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM", Locale.UK);

    private LeakageRules() {}

    /** The groups a finding belongs to, in the card's words. */
    static final String EXPENSES = "expenses";

    static final String SELLERS = "sellers";
    static final String STOCK = "stock";
    static final String CREDIT = "credit";
    static final String PRICES = "prices";

    /**
     * Who a sentence names: the real names for the owner, or the shop's name and "one seller" for a message that leaves the
     * app.
     */
    interface Names {
        String shop(UUID branchId);

        String seller(UUID userId);
    }

    /**
     * One finding before it is worded: its kind, group, the money it involves, the shop and person it is about (either may
     * be null) and its words for a given set of names.
     */
    record Draft(
            String kind,
            String area,
            long impactMinor,
            UUID branchId,
            UUID sellerId,
            String link,
            Function<Names, String> words) {}

    /** Everything the rules read. */
    record Input(
            String currency,
            List<ShopSales> sales,
            List<ExpenseCategory> expenseCategories,
            List<LargeExpense> largeExpenses,
            List<SmallExpenses> smallExpenses,
            List<SellerFigures> sellers,
            List<ShortDay> bankedDays,
            List<SellerDay> sellerDays,
            LocalDate recentFrom,
            List<Usage> usage,
            List<CountShort> countShorts,
            List<BelowZero> belowZero,
            List<Overdue> overdue,
            List<CreditFlow> creditFlow,
            OverLimit overLimit,
            List<BelowFloor> belowFloor,
            List<PriceGap> priceGaps) {}

    /** An item of Prices to check (ADR-171) with what it sold in the last 4 weeks, in base units. */
    record PriceGap(String item, String reason, long sellMinor, long floorMinor, BigDecimal recentQty) {}

    /** Every finding, largest money first. */
    static List<Draft> findings(Input in) {
        Money m = new Money(in.currency());
        Map<UUID, ShopSales> sales = new HashMap<>();
        in.sales().forEach(s -> sales.put(s.branchId(), s));
        List<Draft> out = new ArrayList<>();
        expenseGrowth(in, sales, m, out);
        largeExpenses(in, m, out);
        smallExpenses(in, m, out);
        sellers(in, m, out);
        cashShort(in, m, out);
        usage(in, sales, m, out);
        countShorts(in, m, out);
        belowZero(in, m, out);
        credit(in, m, out);
        prices(in, m, out);
        out.sort(Comparator.comparingLong(Draft::impactMinor).reversed().thenComparing(Draft::kind));
        return out;
    }

    /** How a shop's sales moved: last 4 weeks over the usual 4 weeks (half the 8 before), or 1 with no history. */
    static double salesRatio(ShopSales s) {
        if (s == null || s.base() <= 0) {
            return 1.0;
        }
        return s.recent() / (s.base() / 2.0);
    }

    // ---------------------------------------------------------------------------------------------------- expenses

    private static void expenseGrowth(Input in, Map<UUID, ShopSales> sales, Money m, List<Draft> out) {
        for (ExpenseCategory c : in.expenseCategories()) {
            double usual = c.base() / 2.0;
            if (usual <= 0) {
                continue;
            }
            double ratio = salesRatio(sales.get(c.branchId()));
            long expected = Math.round(usual * ratio);
            long above = c.recent() - expected;
            double growth = c.recent() / usual - 1;
            if (c.recent() >= usual * 1.25 && above >= MIN_MINOR && growth - (ratio - 1) >= 0.25) {
                long usualMinor = Math.round(usual);
                out.add(new Draft(
                        "expense_growth",
                        EXPENSES,
                        above,
                        c.branchId(),
                        null,
                        "/staff/retail/expenses-report",
                        n -> n.shop(c.branchId()) + ": " + c.category() + " expenses were " + m.of(c.recent())
                                + " in the last 4 weeks, " + percent(growth) + " above the usual "
                                + m.of(usualMinor)
                                + salesWords(sales.get(c.branchId())) + "."));
            }
        }
    }

    /** ", while sales rose 5%", or nothing when the shop has no sales in the 8 weeks before to set them against. */
    private static String salesWords(ShopSales s) {
        if (s == null || s.base() <= 0 || s.recent() < 0) {
            return "";
        }
        return ", while sales " + change(salesRatio(s) - 1);
    }

    private static void largeExpenses(Input in, Money m, List<Draft> out) {
        for (LargeExpense e : in.largeExpenses()) {
            long above = e.amount() - e.median();
            if (above < MIN_MINOR) {
                continue;
            }
            out.add(new Draft(
                    "expense_outlier",
                    EXPENSES,
                    above,
                    e.branchId(),
                    null,
                    "/staff/retail/expenses-report",
                    n -> n.shop(e.branchId()) + ": one " + e.category() + " expense of " + m.of(e.amount())
                            + " on "
                            + DAY.format(e.day()) + " is " + times(e.amount(), e.median()) + " the usual "
                            + m.of(e.median()) + " for that category."));
        }
    }

    private static void smallExpenses(Input in, Money m, List<Draft> out) {
        for (SmallExpenses s : in.smallExpenses()) {
            double usualCount = s.baseCount() / 2.0;
            long above = s.recentSum() - Math.round(s.baseSum() / 2.0);
            if (s.recentCount() >= SMALL_FEWEST && s.recentCount() >= 2 * usualCount && above >= MIN_MINOR) {
                out.add(new Draft(
                        "expense_small_repeats",
                        EXPENSES,
                        above,
                        s.branchId(),
                        null,
                        "/staff/retail/expenses-report",
                        n -> n.shop(s.branchId()) + ": " + s.recentCount() + " small " + s.category()
                                + " expenses of " + m.of(s.median()) + " or less came to " + m.of(s.recentSum())
                                + " in the last 4 weeks; the usual is " + Math.round(usualCount) + " for "
                                + m.of(Math.round(s.baseSum() / 2.0)) + "."));
            }
        }
    }

    // ----------------------------------------------------------------------------------------------------- sellers

    /** A rate and how it was formed, for the words. */
    private record Normal(double rate, boolean others) {}

    private static void sellers(Input in, Money m, List<Draft> out) {
        Map<UUID, List<SellerFigures>> byShop = new HashMap<>();
        in.sellers()
                .forEach(s -> byShop.computeIfAbsent(s.branchId(), k -> new ArrayList<>())
                        .add(s));
        for (List<SellerFigures> shop : byShop.values()) {
            for (SellerFigures s : shop) {
                Window2 r = s.recent();
                if (r.sales() < SELLER_FEWEST_SALES || r.salesMinor() <= 0) {
                    continue;
                }
                String perDay = m.of(r.days() == 0 ? 0 : r.salesMinor() / r.days());
                // Discounts and changed prices below the usual price.
                Normal disc = normal(shop, s, w -> w.discountMinor(), w -> w.salesMinor());
                rate(
                        out,
                        s,
                        r.discounts(),
                        r.discountMinor(),
                        r.salesMinor(),
                        disc,
                        "seller_discounts",
                        n -> n.shop(s.branchId())
                                + ": sales by " + n.seller(s.userId()) + " had " + m.of(r.discountMinor())
                                + " off the usual prices on " + r.discounts() + " lines in the last 4 weeks, "
                                + percent((double) r.discountMinor() / r.salesMinor()) + " of their sales of "
                                + perDay
                                + " a day; " + normalWords(disc) + " " + percent(disc.rate()) + ".");
                // Voids made long after the sale.
                Normal voids = normal(shop, s, w -> w.lateVoidMinor(), w -> w.salesMinor() + w.lateVoidMinor());
                rate(
                        out,
                        s,
                        r.lateVoids(),
                        r.lateVoidMinor(),
                        r.salesMinor() + r.lateVoidMinor(),
                        voids,
                        "seller_late_voids",
                        n -> n.shop(s.branchId()) + ": " + r.lateVoids() + " sales by " + n.seller(s.userId())
                                + " worth " + m.of(r.lateVoidMinor()) + " were voided more than "
                                + LATE_VOID_MINUTES + " minutes after the sale in the last 4 weeks, "
                                + percent((double) r.lateVoidMinor() / (r.salesMinor() + r.lateVoidMinor()))
                                + " of their sales; " + normalWords(voids) + " " + percent(voids.rate()) + ".");
                // Returns of their sales.
                Normal ret = normal(shop, s, w -> w.returnMinor(), w -> w.salesMinor());
                rate(
                        out,
                        s,
                        r.returns(),
                        r.returnMinor(),
                        r.salesMinor(),
                        ret,
                        "seller_returns",
                        n -> n.shop(s.branchId())
                                + ": " + r.returns() + " returns of sales by " + n.seller(s.userId())
                                + " gave back "
                                + m.of(r.returnMinor()) + " in the last 4 weeks, "
                                + percent((double) r.returnMinor() / r.salesMinor()) + " of their sales; "
                                + normalWords(ret) + " " + percent(ret.rate()) + ".");
                // Margin: profit over sales against the normal margin.
                Normal margin = normal(shop, s, w -> w.salesMinor() - w.costMinor(), w -> w.salesMinor());
                if (margin == null) {
                    // A new seller in a new shop: no normal to set the margin against yet.
                    continue;
                }
                double own = (double) (r.salesMinor() - r.costMinor()) / r.salesMinor();
                long gapMinor = Math.round((margin.rate() - own) * r.salesMinor());
                if (margin.rate() - own >= 0.05 && gapMinor >= MIN_MINOR) {
                    out.add(new Draft(
                            "seller_margin",
                            SELLERS,
                            gapMinor,
                            s.branchId(),
                            s.userId(),
                            "/staff/retail/margins",
                            n -> n.shop(s.branchId()) + ": sales by " + n.seller(s.userId()) + " of "
                                    + m.of(r.salesMinor()) + " in the last 4 weeks made a margin of " + margin(own)
                                    + "; " + normalWords(margin) + " " + margin(margin.rate()) + ", a difference of "
                                    + m.of(gapMinor) + "."));
                }
            }
        }
    }

    /**
     * The normal of a rate for one seller: the other sellers of the same shop over all 12 weeks when they sold at least
     * ten times the floor; else the seller's own 8 weeks before. Null when neither has sales.
     */
    private static Normal normal(
            List<SellerFigures> shop, SellerFigures s, Function<Window2, Long> part, Function<Window2, Long> whole) {
        long p = 0;
        long w = 0;
        for (SellerFigures o : shop) {
            if (o == s) {
                continue;
            }
            p += part.apply(o.recent()) + part.apply(o.base());
            w += whole.apply(o.recent()) + whole.apply(o.base());
        }
        if (w >= 10 * MIN_MINOR) {
            return new Normal((double) p / w, true);
        }
        long ownWhole = whole.apply(s.base());
        if (ownWhole <= 0) {
            return null;
        }
        return new Normal((double) part.apply(s.base()) / ownWhole, false);
    }

    private static String normalWords(Normal n) {
        return n.others() ? "the other sellers there came to" : "their own usual was";
    }

    private static void rate(
            List<Draft> out,
            SellerFigures s,
            int events,
            long value,
            long whole,
            Normal normal,
            String kind,
            Function<Names, String> words) {
        if (normal == null || events < SELLER_FEWEST_EVENTS || value < MIN_MINOR || whole <= 0) {
            return;
        }
        double own = (double) value / whole;
        long above = value - Math.round(normal.rate() * whole);
        if (own >= 2 * normal.rate() && above >= MIN_MINOR) {
            out.add(new Draft(
                    kind,
                    SELLERS,
                    above,
                    s.branchId(),
                    s.userId(),
                    kind.equals("seller_returns") ? "/staff/retail/returns" : "/staff/retail/controls",
                    words));
        }
    }

    /**
     * Cash short at closing on a seller's days: over the 12 weeks, the banked days of a shop that came short, set against
     * whether the seller made a sale that day. Fires when the seller's days were short at least three times and twice as
     * often as the shop's other banked days.
     */
    private static void cashShort(Input in, Money m, List<Draft> out) {
        Map<UUID, Map<LocalDate, Long>> banked = new HashMap<>();
        in.bankedDays()
                .forEach(d -> banked.computeIfAbsent(d.branchId(), k -> new HashMap<>())
                        .put(d.day(), d.shortMinor()));
        Map<List<UUID>, Set<LocalDate>> worked = new HashMap<>();
        in.sellerDays()
                .forEach(d -> worked.computeIfAbsent(List.of(d.branchId(), d.userId()), k -> new HashSet<>())
                        .add(d.day()));
        for (Map.Entry<List<UUID>, Set<LocalDate>> e : worked.entrySet()) {
            UUID branchId = e.getKey().get(0);
            UUID userId = e.getKey().get(1);
            Map<LocalDate, Long> days = banked.getOrDefault(branchId, Map.of());
            int on = 0;
            int onShort = 0;
            long onSum = 0;
            int off = 0;
            int offShort = 0;
            long offSum = 0;
            boolean recent = false;
            for (Map.Entry<LocalDate, Long> d : days.entrySet()) {
                boolean isShort = d.getValue() > MIN_MINOR / 10;
                if (e.getValue().contains(d.getKey())) {
                    on++;
                    if (isShort) {
                        onShort++;
                        onSum += d.getValue();
                        recent |= !d.getKey().isBefore(in.recentFrom());
                    }
                } else {
                    off++;
                    if (isShort) {
                        offShort++;
                        offSum += d.getValue();
                    }
                }
            }
            if (onShort < SELLER_FEWEST_EVENTS || off < 4 || !recent) {
                continue;
            }
            double onRate = (double) onShort / on;
            double offRate = (double) offShort / off;
            long expected = off == 0 ? 0 : Math.round((double) offSum / off * on);
            long above = onSum - expected;
            if (onRate >= 2 * offRate && onRate >= 0.25 && above >= MIN_MINOR) {
                final int fOn = on;
                final int fShort = onShort;
                final long fSum = onSum;
                out.add(new Draft(
                        "seller_cash_short",
                        SELLERS,
                        above,
                        branchId,
                        userId,
                        "/staff/retail/cash-summary",
                        n -> n.shop(branchId) + ": on " + fShort + " of the " + fOn + " banked days "
                                + n.seller(userId)
                                + " made sales in the last 12 weeks, the cash banked was short by "
                                + m.of(fSum) + " in all; on the other days it was short " + percent(offRate)
                                + " of the time."));
            }
        }
    }

    // ------------------------------------------------------------------------------------------------------- stock

    private static void usage(Input in, Map<UUID, ShopSales> sales, Money m, List<Draft> out) {
        for (Usage u : in.usage()) {
            double usual = u.base() / 2.0;
            if (usual <= 0) {
                continue;
            }
            long expected = Math.round(usual * salesRatio(sales.get(u.branchId())));
            long above = u.recent() - expected;
            if (u.recent() >= 1.5 * expected && above >= MIN_MINOR) {
                String what = "used".equals(u.kind()) ? "Own use" : "Damaged stock";
                out.add(new Draft(
                        "stock_" + u.kind() + "_rising",
                        STOCK,
                        above,
                        u.branchId(),
                        null,
                        "/staff/retail/usage-history",
                        n -> n.shop(u.branchId()) + ": " + what + " came to " + m.of(u.recent())
                                + " at cost in the last 4 weeks, against a usual " + m.of(Math.round(usual))
                                + " for 4 weeks."));
            }
        }
    }

    private static void countShorts(Input in, Money m, List<Draft> out) {
        Map<UUID, Integer> perShop = new HashMap<>();
        for (CountShort c : in.countShorts()) {
            if (c.counts() < COUNT_FEWEST || c.valueMinor() < MIN_MINOR / 4) {
                continue;
            }
            if (perShop.merge(c.branchId(), 1, Integer::sum) > ITEMS_PER_SHOP) {
                continue;
            }
            out.add(new Draft(
                    "stock_count_short",
                    STOCK,
                    c.valueMinor(),
                    c.branchId(),
                    null,
                    "/staff/retail/stocktake",
                    n -> n.shop(c.branchId()) + ": " + c.item() + " was counted short in " + c.counts()
                            + " counts in the last 12 weeks, " + qty(c.qty(), c.unit()) + " in all, "
                            + m.of(c.valueMinor()) + " at cost."));
        }
    }

    private static void belowZero(Input in, Money m, List<Draft> out) {
        Map<UUID, Integer> perShop = new HashMap<>();
        for (BelowZero b : in.belowZero()) {
            if (b.times() < BELOW_ZERO_FEWEST) {
                continue;
            }
            if (perShop.merge(b.branchId(), 1, Integer::sum) > ITEMS_PER_SHOP) {
                continue;
            }
            long value = b.deepest()
                    .multiply(BigDecimal.valueOf(b.cost()))
                    .setScale(0, RoundingMode.HALF_UP)
                    .longValue();
            out.add(new Draft(
                    "stock_below_zero",
                    STOCK,
                    Math.max(0, value),
                    b.branchId(),
                    null,
                    "/staff/retail/stock",
                    n -> n.shop(b.branchId()) + ": " + b.item() + " went below zero " + b.times()
                            + " times in the last 12 weeks, at most " + qty(b.deepest(), b.unit()) + " below, "
                            + m.of(Math.max(0, value))
                            + " at cost: sales were entered for stock the app did not have."));
        }
    }

    // ------------------------------------------------------------------------------------------------------ credit

    private static void credit(Input in, Money m, List<Draft> out) {
        for (Overdue o : in.overdue()) {
            if (o.overdue() < MIN_MINOR) {
                continue;
            }
            out.add(new Draft(
                    "credit_overdue",
                    CREDIT,
                    o.overdue(),
                    o.branchId(),
                    null,
                    "/staff/retail/credit-control",
                    n -> n.shop(o.branchId()) + ": " + m.of(o.overdue()) + " is overdue on " + o.sales()
                            + (o.sales() == 1 ? " credit sale" : " credit sales")
                            + (o.over30() > 0 ? ", " + m.of(o.over30()) + " of it more than 30 days." : ".")));
        }
        for (CreditFlow f : in.creditFlow()) {
            long net = f.givenRecent() - f.collectedRecent();
            long usualNet = Math.max(0, Math.round((f.givenBase() - f.collectedBase()) / 2.0));
            long above = net - usualNet;
            if (net >= MIN_MINOR
                    && f.givenRecent() >= 1.25 * f.collectedRecent()
                    && net > 1.5 * usualNet
                    && above >= MIN_MINOR) {
                out.add(new Draft(
                        "credit_outpacing_collections",
                        CREDIT,
                        above,
                        f.branchId(),
                        null,
                        "/staff/retail/credit-control",
                        n -> n.shop(f.branchId()) + ": " + m.of(f.givenRecent())
                                + " was sold on credit in the last 4"
                                + " weeks and " + m.of(f.collectedRecent())
                                + " collected, so " + m.of(net)
                                + " more went out on credit than came back; the usual is " + m.of(usualNet)
                                + " for 4 weeks."));
            }
        }
        OverLimit l = in.overLimit();
        if (l != null && l.buyers() > 0 && l.overMinor() >= MIN_MINOR / 4) {
            out.add(new Draft(
                    "credit_over_limit",
                    CREDIT,
                    l.overMinor(),
                    null,
                    null,
                    "/staff/retail/customer-ageing",
                    // The glossary's words: a customer who owes, never a "credit buyer".
                    n -> l.buyers() == 1
                            ? "1 customer owes " + m.of(l.overMinor()) + " more than their credit limit."
                            : l.buyers() + " customers owe " + m.of(l.overMinor())
                                    + " more than their credit limits in all."));
        }
    }

    // ------------------------------------------------------------------------------------------------------ prices

    private static void prices(Input in, Money m, List<Draft> out) {
        Map<UUID, List<BelowFloor>> byShop = new HashMap<>();
        in.belowFloor()
                .forEach(b -> byShop.computeIfAbsent(b.branchId(), k -> new ArrayList<>())
                        .add(b));
        for (Map.Entry<UUID, List<BelowFloor>> e : byShop.entrySet()) {
            List<BelowFloor> items = e.getValue();
            long floor = items.stream().mapToLong(BelowFloor::belowFloorMinor).sum();
            long cost = items.stream().mapToLong(BelowFloor::belowCostMinor).sum();
            if (floor < MIN_MINOR) {
                continue;
            }
            items.sort(Comparator.comparingLong(BelowFloor::belowFloorMinor).reversed());
            BelowFloor top = items.getFirst();
            // Two items level at the top: neither is the most.
            boolean oneTop = items.size() == 1 || items.get(1).belowFloorMinor() < top.belowFloorMinor();
            UUID branchId = e.getKey();
            out.add(new Draft(
                    "price_below_floor_sales",
                    PRICES,
                    floor,
                    branchId,
                    null,
                    "/staff/retail/margins",
                    n -> n.shop(branchId) + ": " + items.size()
                            + (items.size() == 1 ? " item was" : " items were")
                            + " sold below cost or the minimum profit in the last 4 weeks, " + m.of(floor)
                            + " under the lowest allowed prices"
                            + (cost > 0 ? ", " + m.of(cost) + " of it below cost" : "")
                            + (oneTop ? "; the most was " + top.item() + ", " + m.of(top.belowFloorMinor()) : "")
                            + "."));
        }
        long gap = 0;
        int count = 0;
        PriceGap top = null;
        long topGap = 0;
        boolean level = false;
        for (PriceGap p : in.priceGaps()) {
            long g = BigDecimal.valueOf(p.floorMinor() - p.sellMinor())
                    .multiply(p.recentQty())
                    .setScale(0, RoundingMode.HALF_UP)
                    .longValue();
            if (g <= 0) {
                continue;
            }
            gap += g;
            count++;
            level = g == topGap || (level && g < topGap);
            if (g > topGap) {
                topGap = g;
                top = p;
            }
        }
        if (gap >= MIN_MINOR && top != null) {
            final long fGap = gap;
            final int fCount = count;
            final PriceGap fTop = top;
            final boolean fLevel = level;
            out.add(new Draft(
                    "price_not_raised",
                    PRICES,
                    gap,
                    null,
                    null,
                    "/staff/retail/prices-to-check",
                    n -> fCount + (fCount == 1 ? " item still sells" : " items still sell")
                            + " below cost or the minimum profit after the cost went up; at the last 4 weeks'"
                            + " sales that"
                            + " is " + m.of(fGap) + " less than the lowest allowed prices. "
                            + (fLevel ? "One of the largest is " : "The most is ") + fTop.item() + ", sold at "
                            + m.of(fTop.sellMinor())
                            + " where the lowest allowed is "
                            + m.of(fTop.floorMinor()) + "."));
        }
    }

    // ------------------------------------------------------------------------------------------------------ words

    /**
     * A margin in words: "35%" of sales, or "17% below cost" when cost was above sales, the share then being of the cost:
     * what cost 120,000 and sold for 100,000 is 17% below cost. So a negative margin never reads as a positive one (the words of {@link ProfitExplainer}).
     */
    static String margin(double rate) {
        // rate is (sales - cost) / sales, so (cost - sales) / cost is -rate / (1 - rate). The sign comes from the same
        // rounded
        // figure that is printed, so a loss too small to show reads "0%", never "0% below cost".
        long p = Math.round((rate < 0 ? -rate / (1 - rate) : rate) * 100);
        return p + "%" + (rate < 0 && p > 0 ? " below cost" : "");
    }

    /** "35%", rounded to a whole percent, never with a sign. */
    static String percent(double fraction) {
        return Math.round(Math.abs(fraction) * 100) + "%";
    }

    /** "rose 5%", "fell 12%" or "stayed level". */
    static String change(double fraction) {
        long p = Math.round(fraction * 100);
        if (p == 0) {
            return "stayed level";
        }
        return (p > 0 ? "rose " : "fell ") + Math.abs(p) + "%";
    }

    /** "4 times", "2.5 times". */
    static String times(long amount, long usual) {
        if (usual <= 0) {
            return "many times";
        }
        BigDecimal t = BigDecimal.valueOf(amount).divide(BigDecimal.valueOf(usual), 1, RoundingMode.HALF_UP);
        return t.stripTrailingZeros().toPlainString() + " times";
    }

    static String qty(BigDecimal qty, String unit) {
        String q = qty.stripTrailingZeros().toPlainString();
        return unit == null ? q : q + " " + unit;
    }

    /** An amount as people write it: "UGX 12,500"; a currency with cents shows two decimals. */
    record Money(String currency) {
        String of(long minor) {
            if (currency == null || "UGX".equals(currency)) {
                return String.format(Locale.ROOT, "UGX %,d", minor);
            }
            return currency + " " + String.format(Locale.ROOT, "%,.2f", BigDecimal.valueOf(minor, 2));
        }
    }

    /** What to do next about a finding of a kind: an action, never a claim about a person or the shop. */
    static String nextStep(String kind) {
        return switch (kind) {
            case "expense_growth" -> "Next: go through these expenses and see which ones you can bring down.";
            case "expense_outlier" -> "Next: look at the receipt for this expense.";
            case "expense_small_repeats" -> "Next: see if these can be paid together, once a week.";
            case "seller_discounts" -> "Next: agree how much may be taken off a price without asking you.";
            case "seller_late_voids" -> "Next: look at these cancelled sales and the reason given for each.";
            case "seller_returns" -> "Next: look at these returns and the reason given for each.";
            case "seller_margin" -> "Next: compare the prices on these sales with your usual prices.";
            case "seller_cash_short" -> "Next: count the cash together at closing.";
            case "stock_used_rising" -> "Next: write down who takes stock for own use, and what for.";
            case "stock_damaged_rising" -> "Next: check how this stock is stored and moved.";
            case "stock_count_short" -> "Next: count this item again and check its last deliveries.";
            case "stock_below_zero" -> "Next: enter the stock that is missing, then count this item.";
            case "credit_overdue" -> "Next: call the customers who are late, the largest amounts first.";
            case "credit_outpacing_collections" -> "Next: collect on the oldest debts before you sell more on credit.";
            case "credit_over_limit" -> "Next: ask for a payment before any more credit is given.";
            case "price_below_floor_sales", "price_not_raised" -> "Next: check the selling prices of these items.";
            default -> "";
        };
    }

    /** The severity of a finding against what the business sold in the last 4 weeks. */
    static String severity(long impactMinor, long recentSalesMinor) {
        if (impactMinor >= Math.max(500_000, recentSalesMinor / 50)) {
            return "high";
        }
        if (impactMinor >= Math.max(100_000, recentSalesMinor / 200)) {
            return "medium";
        }
        return "low";
    }
}
