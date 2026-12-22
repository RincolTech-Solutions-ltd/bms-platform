package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.retail.evening.internal.EveningApi.Cancel;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Compare;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Item;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Owing;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.function.ToLongFunction;

/**
 * The "What to look at" lines of the evening report, written by our code from the report's own figures; no AI is asked and
 * nothing is sent. Each line is a fact that is true whenever it is offered, one of a kind, in a fixed order: what went wrong today
 * first, then what is about to, then what stands, then what went well. No blame and no advice: the owner decides.
 *
 * <p>A line never claims a rank it cannot know. The cancelled sales and the goods taken back reach us {@value #LISTED} at most of
 * each, so a full list is told as "at least". It holds at most {@value #MAX_CHARS} characters, its names cut and never its figures,
 * so the picture has room for it.
 */
final class EveningLines {

    static final int MAX_LINES = 3;
    static final int MAX_CHARS = 120;

    /** A longer name is cut, so that two names and three amounts still fit a line. */
    static final int NAME = 24;

    /** The most cancelled sales, and the most goods taken back, a report lists. */
    static final int LISTED = 20;

    /** A change of sales smaller than this many percent is an ordinary day. */
    static final int MOVED = 20;

    /** A rise above this many percent is one from almost nothing, and its percentage says nothing. */
    static final int MOST = 500;

    /** One line and the kind of thing it tells; {@code buyer} when it names someone who owes. */
    record Point(String kind, String text, boolean buyer) {}

    private EveningLines() {}

    /** At most {@link #MAX_LINES} lines; none for a day on which nothing was sold. */
    static List<String> of(Report r) {
        return points(r).stream().limit(MAX_LINES).map(Point::text).toList();
    }

    /** Everything worth a line, the most pressing first. */
    static List<Point> points(Report r) {
        List<Point> out = new ArrayList<>();
        if (r.total().saleCount() == 0 && r.total().salesMinor() == 0) {
            return out;
        }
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

        loss(r, cur, other, out);
        notBanked(r, cur, other, out);
        fall(r, cur, other, out);
        if (large) {
            out.addAll(undone);
        }
        expenses(r, cur, other, out);
        runningOut(r, other, out);
        pastDue(r, cur, other, out);
        credit(r, cur, other, out);
        rise(r, cur, other, out);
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

    private static void loss(Report r, String cur, boolean other, List<Point> out) {
        ShopDay s = most(r, d -> -d.profitMinor());
        if (s == null) {
            return;
        }
        String loss = EveningText.money(cur, -s.profitMinor());
        add(
                out,
                "loss",
                other
                        ? name(s.name()) + " made a loss of " + loss + " on the day."
                        : name(s.name()) + " ended the day with a loss of " + loss + ".");
    }

    /** How far sales are below the same weekday of last week, when that is worth a line. */
    private static long fell(ShopDay s) {
        Integer pct = EveningText.percent(s.salesMinor(), s.lastWeek().salesMinor());
        return s.salesMinor() < 0 || pct == null || pct > -MOVED
                ? 0
                : s.lastWeek().salesMinor() - s.salesMinor();
    }

    private static long rose(ShopDay s) {
        Integer pct = EveningText.percent(s.salesMinor(), s.lastWeek().salesMinor());
        return pct == null || pct < MOVED || pct > MOST
                ? 0
                : s.salesMinor() - s.lastWeek().salesMinor();
    }

    private static void fall(Report r, String cur, boolean other, List<Point> out) {
        ShopDay s = most(r, EveningLines::fell);
        if (s == null) {
            return;
        }
        if (s.salesMinor() == 0) {
            add(
                    out,
                    "fall",
                    name(s.name()) + " had no sales. " + last(s.lastWeek()) + " they were "
                            + EveningText.money(cur, s.lastWeek().salesMinor()) + ".");
            return;
        }
        add(out, "fall", moved(s, cur, other));
    }

    private static void rise(Report r, String cur, boolean other, List<Point> out) {
        ShopDay s = most(r, EveningLines::rose);
        if (s != null) {
            add(out, "rise", moved(s, cur, other));
        }
    }

    private static String last(Compare then) {
        return "Last " + EveningText.weekday(then.date());
    }

    private static String moved(ShopDay s, String cur, boolean other) {
        String change = EveningText.change(s.salesMinor(), s.lastWeek().salesMinor());
        String now = EveningText.money(cur, s.salesMinor());
        String then = EveningText.money(cur, s.lastWeek().salesMinor());
        String day = "last " + EveningText.weekday(s.lastWeek().date());
        return other
                ? name(s.name()) + " sold " + now + ", " + change + " than " + day + " (" + then + ")."
                : name(s.name()) + " sold " + change + " than " + day + ": " + now + " against " + then + ".";
    }

    private static void notBanked(Report r, String cur, boolean other, List<Point> out) {
        // Many shops bank the next morning. Nothing banked is worth a line only when another shop has banked today.
        boolean banking = r.shops().stream().anyMatch(d -> d.bankedMinor() > 0);
        ShopDay s = most(
                r,
                d -> banking && d.expectedToBankMinor() > 0 && d.bankedMinor() >= 0
                        ? d.expectedToBankMinor() - d.bankedMinor()
                        : 0);
        if (s == null) {
            return;
        }
        String expected = EveningText.money(cur, s.expectedToBankMinor());
        String banked = EveningText.money(cur, s.bankedMinor());
        add(
                out,
                "not_banked",
                s.bankedMinor() == 0
                        ? name(s.name()) + " shows nothing banked. " + expected + " was expected."
                        : other
                                ? name(s.name()) + " banked " + banked + " of the " + expected + " expected."
                                : expected + " was expected to be banked at " + name(s.name()) + ", and " + banked
                                        + " was.");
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
        String profit = EveningText.money(cur, s.profitMinor());
        add(
                out,
                "expenses",
                other
                        ? "Expenses at " + name(s.name()) + " were " + spent + ", more than its profit of " + profit
                                + "."
                        : name(s.name()) + " spent " + spent + " on expenses, more than its profit of " + profit + ".");
    }

    private static void runningOut(Report r, boolean other, List<Point> out) {
        RunningOut o = r.runningOut().stream()
                .min(Comparator.comparing((RunningOut x) -> !"0".equals(x.left()))
                        .thenComparingInt(RunningOut::daysLeft))
                .orElse(null);
        if (o == null) {
            return;
        }
        String item = name(o.name());
        String shop = name(o.shop());
        String lasts =
                o.daysLeft() <= 0 ? "less than a day" : "about " + EveningText.plural(o.daysLeft(), "day", "days");
        add(
                out,
                "running_out",
                "0".equals(o.left())
                        ? item + " is out of stock at " + shop + "."
                        : other
                                ? item + " at " + shop + " will last " + lasts + " at the usual pace."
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
        String buyer = name(o.name());
        out.add(new Point(
                "past_due",
                o.overdueMinor() >= o.owedMinor()
                        ? buyer + " owes " + owed + ", all of it past due."
                        : other
                                ? buyer + " owes " + owed + ", and " + late + " of it is past due."
                                : late + " of the " + owed + " " + buyer + " owes is past due.",
                true));
    }

    private static void credit(Report r, String cur, boolean other, List<Point> out) {
        ShopDay t = r.total();
        // A third of the day's sales or more.
        if (t.salesMinor() <= 0 || t.creditMinor() * 3 < t.salesMinor() || t.creditMinor() > t.salesMinor()) {
            return;
        }
        String credit = EveningText.money(cur, t.creditMinor());
        String sales = EveningText.money(cur, t.salesMinor());
        add(
                out,
                "credit",
                t.creditMinor() == t.salesMinor()
                        ? "All of the day's sales, " + sales + ", were on credit."
                        : other
                                ? credit + " of the day's " + sales + " was sold on credit."
                                : "Of the day's " + sales + " in sales, " + credit + " was on credit.");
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
        String item = name(items.getFirst().name());
        add(
                out,
                "top_item",
                other
                        ? item + " brought in the most, " + sold + "."
                        : "The item that sold most by value was " + item + ", " + sold + ".");
    }

    /** A name as it is typed, on one line, cut when it is long. */
    static String name(String typed) {
        String s = typed == null ? "" : typed.replaceAll("\\s+", " ").strip();
        if (s.isEmpty()) {
            return "a shop";
        }
        return s.codePointCount(0, s.length()) <= NAME
                ? s
                : s.substring(0, s.offsetByCodePoints(0, NAME - 3)).strip() + "...";
    }
}
