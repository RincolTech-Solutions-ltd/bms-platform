package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.retail.evening.internal.EveningApi.Cancel;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Item;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Owing;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import com.rincoltech.bms.retail.reports.EveningFigures;
import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.ToLongFunction;

/**
 * The "What to look at" lines of the evening report, written by our code from the report's own figures; no AI is asked and
 * nothing is sent. Each line is a fact that is true whenever it is offered, one of a kind, in a fixed order: what went wrong today
 * first, then what is about to, then what stands, then what went well. No blame and no advice: the owner decides.
 *
 * <p>A line never claims a rank it cannot know. The cancelled sales and the goods taken back reach us {@value #LISTED} at most of
 * each, so a full list is told as "at least". It holds at most {@value #MAX_CHARS} characters, its names cut and never its figures,
 * so the picture has room for it.
 *
 * <p>The day is still open when the report is made. So sales are set against the same hours of last week ({@link Moment}), or not
 * at all, and what may still change is told "so far" or with the time.
 */
final class EveningLines {

    static final int MAX_LINES = 3;
    static final int MAX_CHARS = 130;

    /** A longer name is cut, so that two names and three amounts still fit a line. */
    static final int NAME = 24;

    /** The most cancelled sales, and the most goods taken back, a report lists. */
    static final int LISTED = EveningFigures.CANCELS;

    /** A change of sales smaller than this many percent is an ordinary day. */
    static final int MOVED = 20;

    /** A rise above this many percent is one from almost nothing, and its percentage says nothing. */
    static final int MOST = 500;

    /** One line and the kind of thing it tells; {@code buyer} when it names someone who owes. */
    record Point(String kind, String text, boolean buyer) {}

    private EveningLines() {}

    /**
     * When the report is made, and what its figures are held against.
     *
     * @param at the clock time
     * @param lastWeek each shop's sales of the same weekday of last week up to that time; a shop that is not in it is not compared
     * @param toleranceMinor how far a banking may be off, by the business's own setting
     */
    record Moment(LocalTime at, Map<UUID, Long> lastWeek, long toleranceMinor) {

        String time() {
            return String.format(Locale.ROOT, "%02d:%02d", at.getHour(), at.getMinute());
        }
    }

    /** At most {@link #MAX_LINES} lines. */
    static List<String> of(Report r, Moment m) {
        return points(r, m).stream().limit(MAX_LINES).map(Point::text).toList();
    }

    /** Everything worth a line, the most pressing first. */
    static List<Point> points(Report r, Moment m) {
        List<Point> out = new ArrayList<>();
        // The same thing in other words from one day to the next, and always the same words for one day.
        boolean other = r.businessDate().toEpochDay() % 2 != 0;
        String cur = r.currency();
        List<Point> undone = new ArrayList<>();
        cancelled(r, cur, other, undone);
        takenBack(r, cur, other, undone);
        if (value(of(r, false)) > value(of(r, true))) {
            undone = undone.reversed();
        }
        // Undone sales worth less than a twentieth of the day's are part of an ordinary day.
        boolean large = Math.max(value(of(r, true)), value(of(r, false))) * 20
                >= r.total().salesMinor();

        if (r.total().saleCount() == 0 && r.total().salesMinor() == 0) {
            // Nothing sold in any shop is a day off, unless every sale of it was cancelled.
            return List.copyOf(undone);
        }
        loss(r, cur, other, out);
        notBanked(r, m, cur, other, out);
        fall(r, m, cur, other, out);
        if (large) {
            out.addAll(undone);
        }
        expenses(r, cur, other, out);
        runningOut(r, other, out);
        pastDue(r, cur, other, out);
        credit(r, cur, other, out);
        rise(r, m, cur, other, out);
        if (!large) {
            out.addAll(undone);
        }
        topItem(r, cur, other, out);
        return List.copyOf(out);
    }

    private static void add(List<Point> out, String kind, String text) {
        out.add(new Point(kind, text, false));
    }

    /** The shop with the most of a figure above zero, or null. */
    private static ShopDay most(Report r, ToLongFunction<ShopDay> figure) {
        return r.shops().stream()
                .filter(s -> figure.applyAsLong(s) > 0)
                .max(Comparator.comparingLong(figure))
                .orElse(null);
    }

    /** The profit the report shows is before expenses, and so is the loss. */
    private static void loss(Report r, String cur, boolean other, List<Point> out) {
        ShopDay s = most(r, d -> -d.profitMinor());
        if (s == null) {
            return;
        }
        String loss = EveningText.money(cur, -s.profitMinor());
        String before = s.expensesMinor() > 0
                ? ", before " + EveningText.money(cur, s.expensesMinor()) + " of expenses."
                : ", before expenses.";
        add(
                out,
                "loss",
                other
                        ? "So far " + shop(s.name()) + " has made a loss of " + loss + before
                        : cap(shop(s.name())) + " is at a loss of " + loss + " so far" + before);
    }

    /** How far sales are below the same hours of last week, when that is worth a line. */
    private static long fell(ShopDay s, Moment m) {
        Long then = m.lastWeek().get(s.branchId());
        Integer pct = then == null ? null : EveningText.percent(s.salesMinor(), then);
        return s.salesMinor() < 0 || pct == null || pct > -MOVED ? 0 : then - s.salesMinor();
    }

    private static long rose(ShopDay s, Moment m) {
        Long then = m.lastWeek().get(s.branchId());
        Integer pct = then == null ? null : EveningText.percent(s.salesMinor(), then);
        return pct == null || pct < MOVED || pct > MOST ? 0 : s.salesMinor() - then;
    }

    private static void fall(Report r, Moment m, String cur, boolean other, List<Point> out) {
        ShopDay s = most(r, d -> fell(d, m));
        if (s == null) {
            return;
        }
        // Sales of 0 may be sales taken back again: only a count of none is no sales.
        if (s.salesMinor() == 0 && s.saleCount() == 0 && !takenBack(r, s)) {
            add(
                    out,
                    "fall",
                    cap(shop(s.name())) + " had no sales by " + m.time() + ". By then last " + weekday(r)
                            + " they were "
                            + EveningText.money(cur, m.lastWeek().get(s.branchId())) + ".");
            return;
        }
        add(out, "fall", moved(r, s, m, cur, other));
    }

    /** Whether the day's list holds goods taken back at the shop, which it names. */
    private static boolean takenBack(Report r, ShopDay s) {
        return of(r, false).stream().anyMatch(c -> Objects.equals(c.shop(), s.name()));
    }

    private static void rise(Report r, Moment m, String cur, boolean other, List<Point> out) {
        ShopDay s = most(r, d -> rose(d, m));
        if (s != null) {
            add(out, "rise", moved(r, s, m, cur, other));
        }
    }

    private static String weekday(Report r) {
        return EveningText.weekday(r.businessDate());
    }

    private static String moved(Report r, ShopDay s, Moment m, String cur, boolean other) {
        long before = m.lastWeek().get(s.branchId());
        String told = EveningText.money(cur, s.salesMinor());
        String than = ", " + EveningText.change(s.salesMinor(), before) + " than by then last " + weekday(r) + " ("
                + EveningText.money(cur, before) + ").";
        return other
                ? cap(shop(s.name())) + "'s sales were " + told + " by " + m.time() + than
                : "By " + m.time() + " sales at " + shop(s.name()) + " were " + told + than;
    }

    /** Two figures side by side: the money banked may be an earlier day's, so it is never told as a part of today's. */
    private static void notBanked(Report r, Moment m, String cur, boolean other, List<Point> out) {
        // Many shops bank the next morning. Nothing banked is worth a line only when another shop has banked today.
        boolean banking = r.shops().stream().anyMatch(d -> d.bankedMinor() > 0);
        ShopDay s = most(r, d -> {
            long shortBy = d.expectedToBankMinor() - d.bankedMinor();
            return banking && d.expectedToBankMinor() > 0 && d.bankedMinor() >= 0 && shortBy > m.toleranceMinor()
                    ? shortBy
                    : 0;
        });
        if (s == null) {
            return;
        }
        String expected = EveningText.money(cur, s.expectedToBankMinor());
        String banked = EveningText.money(cur, s.bankedMinor());
        add(
                out,
                "not_banked",
                s.bankedMinor() == 0
                        ? cap(shop(s.name())) + " had banked nothing by " + m.time() + ". " + expected
                                + " was expected so far."
                        : other
                                ? cap(shop(s.name())) + " had banked " + banked + " by " + m.time() + ". " + expected
                                        + " was expected so far."
                                : "By " + m.time() + " " + banked + " was banked at " + shop(s.name()) + ", and "
                                        + expected + " was expected so far.");
    }

    private static List<Cancel> of(Report r, boolean cancelled) {
        return r.cancels().stream()
                .filter(c -> "cancelled".equals(c.kind()) == cancelled)
                .toList();
    }

    private static long value(List<Cancel> events) {
        return events.stream().mapToLong(Cancel::valueMinor).sum();
    }

    private static void cancelled(Report r, String cur, boolean other, List<Point> out) {
        List<Cancel> events = of(r, true);
        long value = value(events);
        if (value <= 0) {
            return;
        }
        boolean full = events.size() >= LISTED;
        String count = (full ? "At least " : "") + EveningText.plural(events.size(), "sale", "sales");
        String worth = "worth " + (full ? "at least " : "") + EveningText.money(cur, value);
        String were = events.size() == 1 ? " was" : " were";
        add(
                out,
                "cancelled",
                other
                        ? count + were + " cancelled, " + worth + "."
                        : count + ", " + worth + "," + were + " cancelled.");
    }

    private static void takenBack(Report r, String cur, boolean other, List<Point> out) {
        List<Cancel> events = of(r, false);
        long value = value(events);
        if (value <= 0) {
            return;
        }
        String worth = (events.size() >= LISTED ? "at least " : "") + EveningText.money(cur, value);
        add(
                out,
                "taken_back",
                other ? "Goods worth " + worth + " were taken back." : "Buyers returned goods worth " + worth + ".");
    }

    private static void expenses(Report r, String cur, boolean other, List<Point> out) {
        ShopDay s = most(r, d -> d.profitMinor() >= 0 ? d.expensesMinor() - d.profitMinor() : 0);
        if (s == null) {
            return;
        }
        String spent = EveningText.money(cur, s.expensesMinor());
        String made = EveningText.money(cur, s.profitMinor());
        add(
                out,
                "expenses",
                other
                        ? "Expenses at " + shop(s.name()) + " are " + spent + " so far, more than the " + made
                                + " it made before them."
                        : cap(shop(s.name())) + " has spent " + spent + " so far, more than the " + made
                                + " it made before expenses.");
    }

    /** What the shop still has of it, "0.000" as the service writes it; null when it is not a number. */
    private static boolean none(RunningOut o) {
        try {
            return new BigDecimal(o.left()).signum() <= 0;
        } catch (NumberFormatException | NullPointerException e) {
            return false;
        }
    }

    private static void runningOut(Report r, boolean other, List<Point> out) {
        RunningOut o = r.runningOut().stream()
                .min(Comparator.comparing((RunningOut x) -> !none(x)).thenComparingInt(RunningOut::daysLeft))
                .orElse(null);
        if (o == null) {
            return;
        }
        String item = name(o.name(), "an item");
        String shop = shop(o.shop());
        String lasts =
                o.daysLeft() <= 0 ? "less than a day" : "about " + EveningText.plural(o.daysLeft(), "day", "days");
        add(
                out,
                "running_out",
                none(o)
                        ? cap(item) + " is out of stock at " + shop + "."
                        : other
                                ? cap(item) + " at " + shop + " will last " + lasts + " at the usual pace."
                                : "At the usual pace, " + item + " at " + shop + " will last " + lasts + ".");
    }

    private static void pastDue(Report r, String cur, boolean other, List<Point> out) {
        Owing o = r.owing().stream()
                .filter(x -> x.overdueMinor() > 0)
                .max(Comparator.comparingLong(Owing::overdueMinor))
                .orElse(null);
        if (o == null) {
            return;
        }
        String owed = EveningText.money(cur, o.owedMinor());
        String late = EveningText.money(cur, o.overdueMinor());
        String buyer = name(o.name(), "a buyer");
        out.add(new Point(
                "past_due",
                o.overdueMinor() >= o.owedMinor()
                        ? cap(buyer) + " owes " + owed + ", all of it past due."
                        : other
                                ? cap(buyer) + " owes " + owed + ", and " + late + " of it is past due."
                                : late + " of the " + owed + " " + buyer + " owes is past due.",
                true));
    }

    private static void credit(Report r, String cur, boolean other, List<Point> out) {
        ShopDay t = r.total();
        // A third of the day's sales or more. Each way of paying is net of what was taken back, so one below zero hides
        // sales of
        // another, and then no share is told.
        if (t.salesMinor() <= 0
                || t.creditMinor() * 3 < t.salesMinor()
                || Math.min(Math.min(t.cashMinor(), t.mobileMoneyMinor()), t.otherMinor()) < 0) {
            return;
        }
        String credit = EveningText.money(cur, t.creditMinor());
        String sales = EveningText.money(cur, t.salesMinor());
        add(
                out,
                "credit",
                other
                        ? credit + " of the day's " + sales + " in sales so far was on credit."
                        : "Of the day's " + sales + " in sales so far, " + credit + " was on credit.");
    }

    private static void topItem(Report r, String cur, boolean other, List<Point> out) {
        List<Item> items = r.topItems();
        if (items.isEmpty()
                || items.getFirst().salesMinor() <= 0
                || (items.size() > 1
                        && items.get(1).salesMinor() >= items.getFirst().salesMinor())) {
            return;
        }
        String sold = EveningText.money(cur, items.getFirst().salesMinor());
        String item = name(items.getFirst().name(), "an item");
        add(
                out,
                "top_item",
                other
                        ? cap(item) + " has brought in the most so far, " + sold + "."
                        : "The item that has sold most by value so far is " + item + ", " + sold + ".");
    }

    private static String shop(String typed) {
        return name(typed, "a shop");
    }

    /** A name as it is typed, on one line, cut when it is long; {@code missing} when there is none. */
    static String name(String typed, String missing) {
        String s = typed == null ? "" : typed.replaceAll("\\s+", " ").strip();
        if (s.isEmpty()) {
            return missing;
        }
        return s.codePointCount(0, s.length()) <= NAME
                ? s
                : s.substring(0, s.offsetByCodePoints(0, NAME - 3)).strip() + "...";
    }

    /** Its first letter as a sentence starts. */
    private static String cap(String words) {
        int first = words.offsetByCodePoints(0, 1);
        return words.substring(0, first).toUpperCase(Locale.ROOT) + words.substring(first);
    }
}
