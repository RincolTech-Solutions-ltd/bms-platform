package com.rincoltech.bms.retail.leakage.internal;

import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Acts;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BankedDay;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowFloor;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.BelowZero;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

/**
 * The fixed rules of Where money is leaking (issue #1152, ADR-195), over the aggregates of {@link LeakageRepository}. A
 * pure function of its input: no clock, no database, no principal, so every rule is tested on planted figures. Each rule
 * sets a shop's last 4 weeks against its own normal (the 8 weeks before, scaled by how sales moved), a person's changed prices
 * against the other sellers of the shop or their own 8 weeks before, and what a person cancelled or took back against their own weeks
 * before; it judges a shop's cash by its running balance over the 12 weeks; and it stays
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

    /** The days of their own a person needs at the shop, in the 8 weeks before, to be named at all (issue #1382). */
    static final int PERSON_FEWEST_DAYS = 10;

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
     * Who a sentence names: the real names for the owner, or the shop's name and "one person" for a message that leaves the
     * app.
     */
    interface Names {
        String shop(UUID branchId);

        String seller(UUID userId);
    }

    /**
     * One finding before it is worded: its kind, group, the money it involves, the shop and person it is about (either may
     * be null), its words for a given set of names, and the records to open one by one (null for none).
     */
    record Draft(
            String kind,
            String area,
            long impactMinor,
            UUID branchId,
            UUID sellerId,
            String link,
            Function<Names, String> words,
            List<Open> opens) {

        /** With no record of its own to open. */
        Draft(
                String kind,
                String area,
                long impactMinor,
                UUID branchId,
                UUID sellerId,
                String link,
                Function<Names, String> words) {
            this(kind, area, impactMinor, branchId, sellerId, link, words, null);
        }
    }

    /** One record to open: its words for a given set of names, and its address in the app. */
    record Open(Function<Names, String> label, String link) {}

    /** Everything the rules read. */
    record Input(
            String currency,
            List<ShopSales> sales,
            List<ExpenseCategory> expenseCategories,
            List<LargeExpense> largeExpenses,
            List<SmallExpenses> smallExpenses,
            List<SellerFigures> sellers,
            List<Acts> lateVoids,
            List<Acts> returns,
            List<BankedDay> bankedDays,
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
        lateVoids(in, sales, m, out);
        returns(in, sales, m, out);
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
                if (r.sales() < SELLER_FEWEST_SALES
                        || r.salesMinor() <= 0
                        || s.base().days() < PERSON_FEWEST_DAYS) {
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
                                + ": " + n.seller(s.userId()) + " took " + m.of(r.discountMinor())
                                + " off the usual prices on " + r.discounts()
                                + " lines of their own sales in the last 4 weeks, "
                                + percent((double) r.discountMinor() / r.salesMinor()) + " of those sales of "
                                + perDay
                                + " a day; " + normalWords(disc) + " " + percent(disc.rate()) + ".");
            }
        }
    }

    /** A person is named for a cancelled sale only as the one who cancelled it, whoever sold it (issue #1382). */
    private static void lateVoids(Input in, Map<UUID, ShopSales> sales, Money m, List<Draft> out) {
        for (Acts a : in.lateVoids()) {
            act(
                    out,
                    sales,
                    a,
                    "seller_late_voids",
                    "/staff/retail/sales",
                    n -> n.shop(a.branchId()) + ": " + n.seller(a.userId()) + " cancelled " + a.recent()
                            + " sales more than " + LATE_VOID_MINUTES
                            + " minutes after the sale in the last 4 weeks, worth "
                            + aWeek(a, m),
                    a.sales().stream()
                            .map(x -> new Open(n -> "sale " + x.no(), "/staff/retail/sales" + "/" + x.id()))
                            .toList());
        }
    }

    /** A person is named for goods taken back only as the one who recorded the return, whoever sold them (issue #1382). */
    private static void returns(Input in, Map<UUID, ShopSales> sales, Money m, List<Draft> out) {
        for (Acts a : in.returns()) {
            act(
                    out,
                    sales,
                    a,
                    "seller_returns",
                    "/staff/retail/returns",
                    n -> n.shop(a.branchId()) + ": " + n.seller(a.userId()) + " recorded " + a.recent()
                            + " returns in the last 4 weeks, worth " + aWeek(a, m),
                    null);
        }
    }

    /** Both periods as an average a week, the one before since the person's first record in it. */
    private static String aWeek(Acts a, Money m) {
        return m.of(Math.round(a.recentMinor() / 4.0)) + " a week on average; before that it was "
                + m.of(Math.round(weekly(a))) + " a week.";
    }

    private static double weekly(Acts a) {
        return a.baseMinor() * 7.0 / Math.max(7, a.baseSpan());
    }

    /**
     * What one person did three times or more in the last 4 weeks, at twice their own usual or more: their average a week before, scaled
     * by how the shop's sales moved. Someone with fewer than {@link #PERSON_FEWEST_DAYS} days of their own at the shop before has no
     * usual, and is not named.
     */
    private static void act(
            List<Draft> out,
            Map<UUID, ShopSales> sales,
            Acts a,
            String kind,
            String link,
            Function<Names, String> words,
            List<Open> opens) {
        ShopSales shop = sales.get(a.branchId());
        if (shop == null
                || shop.base() <= 0
                || a.recent() < SELLER_FEWEST_EVENTS
                || a.baseDays() < PERSON_FEWEST_DAYS) {
            return;
        }
        double usual = weekly(a) * 4;
        // Never against less than the sentence shows as their usual.
        long normal = Math.round(usual * Math.max(1, salesRatio(shop)));
        long above = a.recentMinor() - normal;
        if (a.recentMinor() >= 2 * normal && above >= MIN_MINOR) {
            out.add(new Draft(kind, SELLERS, above, a.branchId(), a.userId(), link, words, opens));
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
            out.add(new Draft(kind, SELLERS, above, s.branchId(), s.userId(), "/staff/retail/controls", words));
        }
    }

    /** What a day's banking may be short without counting, whatever the business's own tolerance. */
    static final long SHORT_MINOR = MIN_MINOR / 10;

    /** The most days a finding names, and the most records it opens one by one. */
    static final int DAYS_NAMED = 5;

    /** A banking may be of whole days up to this many days old, and of up to this many days together. */
    static final int WAITING = 7;

    /** The banking days that must each show a shortage before it is told: one alone may look like it by chance. */
    static final int STAYS = 3;

    /**
     * The cash of one shop that should have been banked by now and was not (issue #1382).
     *
     * @param missingMinor the least that must be missing, however the shop banks; 0 when all of it may have arrived or be waiting
     * @param days the days that banked less than their own amount since the shop last had everything banked
     */
    record Short(long missingMinor, List<LocalDate> days) {}

    /**
     * Judges the running balance of the whole window: what each day's records say should be banked, less what was banked, never below
     * nothing. From it comes the money that may still be waiting, and only what is left on three banking days or more is short.
     *
     * <ul>
     *   <li>A banking of a day's own amount leaves nothing of that day waiting.
     *   <li>A banking that is just the amount of one or more earlier whole days leaves every day after them waiting: a shop that banks the
     *       next morning, every second day or once a week. This comes before the first, so a banking that could be either is taken as
     *       money still waiting.
     *   <li>Any other banking may leave its own day and the day before waiting.
     * </ul>
     *
     * <p>What was short on a day is still missing only as far as the balance never fell below it since. Cash drawn from the bank and banked
     * again makes up nothing. A day of the imported history is not judged. Today's takings are not due yet, but money banked today for
     * other days counts.
     */
    static Short shortCash(List<BankedDay> all, LocalDate from, LocalDate today) {
        List<BankedDay> days = all.stream()
                .filter(d -> !d.imported() && !d.day().isAfter(today))
                .sorted(Comparator.comparing(BankedDay::day))
                .toList();
        // Books that began well inside the window have no money of days before it.
        boolean earlier = !days.isEmpty() && days.getFirst().day().isBefore(from.plusDays(2 * WAITING));
        List<LocalDate> shorts = new ArrayList<>();
        List<LocalDate> unbanked = new ArrayList<>();
        // What was surely missing on each banking day, lowered as the balance falls; newest last.
        List<Long> sure = new ArrayList<>();
        long balance = 0;
        long drawn = 0;
        for (int t = 0; t < days.size(); t++) {
            BankedDay d = days.get(t);
            drawn = Math.max(0, drawn + d.withdrawnMinor());
            long off = d.expectedMinor() - d.bankedMinor();
            if (d.day().equals(today)) {
                off = Math.abs(off) <= allowed(d) ? 0 : -d.bankedMinor();
            }
            if (off < 0) {
                long again = Math.min(-off, drawn);
                drawn -= again;
                off += again;
            }
            // Small change is not short, and is not added up either.
            balance = Math.max(0, balance + (off > 0 && off <= allowed(d) ? 0 : off));
            if (balance == 0) {
                shorts.clear();
                unbanked.clear();
            }
            long now = balance;
            sure.replaceAll(x -> Math.min(x, now));
            if (d.day().equals(today)) {
                break;
            }
            if (d.bankedMinor() <= 0) {
                if (off > allowed(d)) {
                    unbanked.add(d.day());
                }
                continue;
            }
            long waiting = waitingAfterWholeDays(days, t, earlier);
            boolean own = waiting < 0 && Math.abs(d.expectedMinor() - d.bankedMinor()) <= allowed(d);
            if (own) {
                shorts.addAll(unbanked);
            } else if (waiting < 0 && off > allowed(d)) {
                shorts.add(d.day());
            }
            unbanked.clear();
            if (waiting < 0) {
                waiting = own ? 0 : takings(d) + (t > 0 ? takings(days.get(t - 1)) : 0);
            }
            sure.add(Math.max(0, balance - waiting));
        }
        long missing = sure.size() < STAYS
                ? 0
                : sure.stream().sorted(Comparator.reverseOrder()).toList().get(STAYS - 1);
        return new Short(missing, List.copyOf(shorts));
    }

    /**
     * The takings still waiting when the banking of day {@code t} is the amount of earlier whole days, the most when it may be several
     * such runs; -1 when it is none. With {@code earlier} there were days before the first one read, and a banking that could reach back
     * to them counts as one.
     */
    private static long waitingAfterWholeDays(List<BankedDay> days, int t, boolean earlier) {
        long banked = days.get(t).bankedMinor();
        long allowed = allowed(days.get(t));
        long waiting = takings(days.get(t));
        long most = -1;
        for (int last = t - 1; last >= Math.max(-1, t - WAITING); last--) {
            long sum = 0;
            int first = last;
            for (; first >= 0 && last - first < WAITING; first--) {
                sum += days.get(first).expectedMinor();
                if (Math.abs(banked - sum) <= allowed) {
                    most = waiting;
                }
            }
            if (earlier && first < 0 && last - first < WAITING && banked >= sum - allowed) {
                most = waiting;
            }
            if (last >= 0) {
                waiting += takings(days.get(last));
            }
        }
        return most;
    }

    private static long takings(BankedDay d) {
        return Math.max(0, d.expectedMinor());
    }

    private static long allowed(BankedDay d) {
        return Math.max(SHORT_MINOR, d.toleranceMinor());
    }

    /**
     * Cash that should have been banked and was not, over the 12 weeks. It names the shop, the days and the least amount, and never a
     * person: the books do not say in whose hands the money was.
     */
    private static void cashShort(Input in, Money m, List<Draft> out) {
        Map<UUID, List<BankedDay>> shops = new LinkedHashMap<>();
        in.bankedDays()
                .forEach(d -> shops.computeIfAbsent(d.branchId(), k -> new ArrayList<>())
                        .add(d));
        shops.forEach((branchId, days) -> {
            Short s = shortCash(
                    days, in.recentFrom().minusDays(56), in.recentFrom().plusDays(27));
            List<LocalDate> all = s.days();
            if (s.missingMinor() < MIN_MINOR
                    || s.missingMinor() <= allowed(days.getLast())
                    || all.isEmpty()
                    || all.getLast().isBefore(in.recentFrom())) {
                return;
            }
            List<LocalDate> named = all.subList(Math.max(0, all.size() - DAYS_NAMED), all.size());
            out.add(new Draft(
                    "cash_short",
                    CASH,
                    s.missingMinor(),
                    branchId,
                    null,
                    "/staff/retail/cash-summary",
                    n -> n.shop(branchId) + ": at least " + m.of(s.missingMinor())
                            + " that should be banked by now is not. Less than the day's own amount was banked on "
                            + all.size() + (all.size() == 1 ? " day (" : " days (")
                            + (named.size() < all.size() ? "the last " + named.size() + ": " : "") + dates(named)
                            + "). Open " + (named.size() == 1 ? "that day" : "those days")
                            + " in the Cash summary to compare the cash book with the bank slips.",
                    named.stream()
                            .map(d -> new Open(
                                    n -> DAY.format(d) + ", " + n.shop(branchId),
                                    "/staff/retail/cash-summary" + "?day=" + d))
                            .toList()));
        });
    }

    /** "28 Nov, 12, 14 and 15 Dec": the month once, after the last of its days. */
    static String dates(List<LocalDate> days) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < days.size(); i++) {
            LocalDate d = days.get(i);
            boolean last = i == days.size() - 1;
            boolean monthEnds = last || days.get(i + 1).getMonth() != d.getMonth();
            out.append(i == 0 ? "" : last ? " and " : ", ").append(monthEnds ? DAY.format(d) : d.getDayOfMonth());
        }
        return out.toString();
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
            case "cash_short" -> "Next: count the cash together at closing.";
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
