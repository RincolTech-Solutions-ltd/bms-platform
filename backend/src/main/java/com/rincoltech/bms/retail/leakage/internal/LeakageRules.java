package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BankedDay;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowFloor;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowZero;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CashHand;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CountShort;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CreditFlow;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ExpenseCategory;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.LargeExpense;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.OverLimit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Overdue;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SellerFigures;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShopSales;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NavigableMap;
import java.util.Set;
import java.util.TreeMap;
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
    static final String CASH = "cash";
    static final String CREDIT = "credit";
    static final String PRICES = "prices";

    /**
     * Who a sentence names: the real names for the owner, codes ({@code Shop 1}, {@code Seller A}) for the model, or the
     * shop's name and "one seller" for a message that leaves the app.
     */
    interface Names {
        String shop(UUID branchId);

        String seller(UUID userId);
    }

    /**
     * One finding before it is worded: its kind, group, the money it involves, the shop and person it is about (either may
     * be null) and its words for a given set of names.
     *
     * @param fewBuyers what fewer than {@link #FEWEST_BUYERS} buyers owe: it stays on the owner's card and is never sent to
     *     the AI assistant, as a figure about fewer than five loans is not (ADR-037, ADR-210)
     */
    record Draft(
            String kind,
            String area,
            long impactMinor,
            UUID branchId,
            UUID sellerId,
            String link,
            Function<Names, String> words,
            boolean fewBuyers) {

        Draft(
                String kind,
                String area,
                long impactMinor,
                UUID branchId,
                UUID sellerId,
                String link,
                Function<Names, String> words) {
            this(kind, area, impactMinor, branchId, sellerId, link, words, false);
        }
    }

    /** What fewer buyers than this owe is a figure about a person, so it is not sent to the AI assistant. */
    static final int FEWEST_BUYERS = 5;

    /** Everything the rules read. */
    record Input(
            String currency,
            List<ShopSales> sales,
            List<ExpenseCategory> expenseCategories,
            List<LargeExpense> largeExpenses,
            List<SmallExpenses> smallExpenses,
            List<SellerFigures> sellers,
            List<BankedDay> bankedDays,
            List<CashHand> cashHands,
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
        if (s == null || s.base() <= 0) {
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

    /** What a day's banking may be short without counting, whatever the business's own tolerance. */
    static final long SHORT_MINOR = MIN_MINOR / 10;

    static final int SHORT_FEWEST = 3;

    /**
     * What is still missing of each banked day of one shop, by the day (issue #1382). A day has one expected amount, set against
     * all its bankings. What a later day banked above its own expected amount first makes up the oldest day still missing money,
     * a day with nothing banked included, so a shop that catches up is not called short. A day of the imported history is never
     * short.
     */
    static NavigableMap<LocalDate, Long> missing(List<BankedDay> days) {
        NavigableMap<LocalDate, Long> open = new TreeMap<>();
        NavigableMap<LocalDate, BankedDay> byDay = new TreeMap<>();
        days.forEach(d -> byDay.put(d.day(), d));
        for (BankedDay d : byDay.values()) {
            long off = d.expectedMinor() - d.bankedMinor();
            if (off > 0) {
                if (!d.imported()) {
                    open.put(d.day(), off);
                }
                continue;
            }
            long over = -off;
            while (over > 0 && !open.isEmpty()) {
                Map.Entry<LocalDate, Long> oldest = open.firstEntry();
                long paid = Math.min(over, oldest.getValue());
                over -= paid;
                if (paid == oldest.getValue()) {
                    open.pollFirstEntry();
                } else {
                    open.put(oldest.getKey(), oldest.getValue() - paid);
                }
            }
        }
        NavigableMap<LocalDate, Long> out = new TreeMap<>();
        for (BankedDay d : byDay.values()) {
            if (d.bankedMinor() > 0 && !d.imported()) {
                long still = open.getOrDefault(d.day(), 0L);
                out.put(d.day(), still > Math.max(SHORT_MINOR, d.toleranceMinor()) ? still : 0);
            }
        }
        return out;
    }

    /**
     * Cash banked short, over the 12 weeks before today: today's shop is still taking money. A person is named only for the days on
     * which they alone took cash and also did all the banking, when those were short at least three times, a quarter of the time and
     * twice as often as the shop's other banked days. When others had the money in hand too, nobody can be told apart, so the
     * shop is named and no person.
     */
    private static void cashShort(Input in, Money m, List<Draft> out) {
        Map<UUID, List<BankedDay>> shops = new LinkedHashMap<>();
        in.bankedDays()
                .forEach(d -> shops.computeIfAbsent(d.branchId(), k -> new ArrayList<>())
                        .add(d));
        Map<UUID, Map<LocalDate, List<CashHand>>> hands = new HashMap<>();
        in.cashHands()
                .forEach(h -> hands.computeIfAbsent(h.branchId(), k -> new HashMap<>())
                        .computeIfAbsent(h.day(), k -> new ArrayList<>())
                        .add(h));
        shops.forEach((branchId, days) -> {
            NavigableMap<LocalDate, Long> banked = missing(days);
            Map<UUID, Set<LocalDate>> alone = new LinkedHashMap<>();
            banked.keySet().forEach(day -> {
                List<CashHand> that = hands.getOrDefault(branchId, Map.of()).getOrDefault(day, List.of());
                boolean one = that.stream().map(CashHand::userId).distinct().count() == 1;
                if (one
                        && that.stream().anyMatch(CashHand::banked)
                        && !that.stream().allMatch(CashHand::banked)) {
                    alone.computeIfAbsent(that.getFirst().userId(), k -> new HashSet<>())
                            .add(day);
                }
            });
            boolean named = false;
            for (Map.Entry<UUID, Set<LocalDate>> e : alone.entrySet()) {
                named |= shortAlone(branchId, e.getKey(), e.getValue(), banked, in.recentFrom(), m, out);
            }
            Short all = Short.of(banked, banked.keySet(), in.recentFrom());
            if (!named && all.days() >= SHORT_FEWEST && all.recent() && all.sum() >= MIN_MINOR) {
                int of = banked.size();
                out.add(new Draft(
                        "cash_short",
                        CASH,
                        all.sum(),
                        branchId,
                        null,
                        "/staff/retail/cash-summary",
                        n -> n.shop(branchId) + ": on " + all.days() + " of the " + of
                                + " banked days in the last 12 weeks, the cash banked was short by " + m.of(all.sum())
                                + " in all."));
            }
        });
    }

    /** How many of some banked days were short, by how much in all, and whether one was in the last 4 weeks. */
    private record Short(int days, long sum, boolean recent) {

        static Short of(NavigableMap<LocalDate, Long> banked, Set<LocalDate> asked, LocalDate recentFrom) {
            int days = 0;
            long sum = 0;
            boolean recent = false;
            for (Map.Entry<LocalDate, Long> d : banked.entrySet()) {
                if (d.getValue() > 0 && asked.contains(d.getKey())) {
                    days++;
                    sum += d.getValue();
                    recent |= !d.getKey().isBefore(recentFrom);
                }
            }
            return new Short(days, sum, recent);
        }
    }

    private static boolean shortAlone(
            UUID branchId,
            UUID userId,
            Set<LocalDate> alone,
            NavigableMap<LocalDate, Long> banked,
            LocalDate recentFrom,
            Money m,
            List<Draft> out) {
        Set<LocalDate> others = new HashSet<>(banked.keySet());
        others.removeAll(alone);
        Short on = Short.of(banked, alone, recentFrom);
        Short off = Short.of(banked, others, recentFrom);
        if (on.days() < SHORT_FEWEST || others.size() < 4 || !on.recent()) {
            return false;
        }
        double onRate = (double) on.days() / alone.size();
        double offRate = (double) off.days() / others.size();
        long above = on.sum() - Math.round((double) off.sum() / others.size() * alone.size());
        if (onRate < 2 * offRate || onRate < 0.25 || above < MIN_MINOR) {
            return false;
        }
        out.add(new Draft(
                "seller_cash_short",
                SELLERS,
                above,
                branchId,
                userId,
                "/staff/retail/cash-summary",
                n -> n.shop(branchId) + ": on " + on.days() + " of the " + alone.size() + " days " + n.seller(userId)
                        + " alone took cash and did the banking in the last 12 weeks, the cash banked was short by "
                        + m.of(on.sum()) + " in all; on the other banked days it was short " + percent(offRate)
                        + " of the time."));
        return true;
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
                            + (o.over30() > 0 ? ", " + m.of(o.over30()) + " of it more than 30 days." : "."),
                    o.buyers() < FEWEST_BUYERS));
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
                                + " collected, so what buyers owe grew by "
                                + m.of(net) + "; the usual growth is " + m.of(usualNet) + " for 4 weeks."));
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
                                    + " more than their credit limits in all.",
                    l.buyers() < FEWEST_BUYERS));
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
                            + (cost > 0 ? ", " + m.of(cost) + " of it below cost" : "") + "; the most was "
                            + top.item() + ", " + m.of(top.belowFloorMinor()) + "."));
        }
        long gap = 0;
        int count = 0;
        PriceGap top = null;
        long topGap = 0;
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
            if (g > topGap) {
                topGap = g;
                top = p;
            }
        }
        if (gap >= MIN_MINOR && top != null) {
            final long fGap = gap;
            final int fCount = count;
            final PriceGap fTop = top;
            out.add(new Draft(
                    "price_not_raised",
                    PRICES,
                    gap,
                    null,
                    null,
                    "/staff/retail/prices-to-check",
                    n -> fCount + (fCount == 1 ? " item still sells" : " items still sell")
                            + " below cost or the minimum profit after its cost went up; at the last 4 weeks'"
                            + " sales that"
                            + " is " + m.of(fGap) + " less than the lowest allowed prices. The most is "
                            + fTop.item() + ", sold at " + m.of(fTop.sellMinor())
                            + " where the lowest allowed is "
                            + m.of(fTop.floorMinor()) + "."));
        }
    }

    // ------------------------------------------------------------------------------------------------------ words

    /**
     * A margin in words: "35%", or "17% below cost" when cost was above sales, so a negative margin never reads as a
     * positive one (the words of {@link ProfitExplainer}).
     */
    static String margin(double rate) {
        // The sign comes from the same rounded figure that is printed, so -0.5% reads "1% below cost", never "1%".
        long p = Math.round(Math.abs(rate) * 100);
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
