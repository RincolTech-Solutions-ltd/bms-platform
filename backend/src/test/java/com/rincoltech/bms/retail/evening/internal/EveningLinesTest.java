package com.rincoltech.bms.retail.evening.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.evening.internal.EveningApi.Cancel;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Compare;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Item;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Owing;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import com.rincoltech.bms.retail.evening.internal.EveningLines.Moment;
import com.rincoltech.bms.retail.evening.internal.EveningLines.Point;
import com.rincoltech.bms.retail.stock.Quantities;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.TreeSet;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * The "What to look at" lines (issue #1378, FR-RET-121): over many made-up days every line our code can write is read back by a
 * shape of its own and held to the figures of the thing it names. The days have the forms the figures service sends: quantities
 * with three places, a shop with no name, sales net of goods taken back. {@code EveningReportIT} has the same through the real
 * service. Fabricated names and amounts.
 */
class EveningLinesTest {

    static final LocalTime AT = LocalTime.of(21, 30);

    /** A made-up day and what it is held against. */
    record Case(Report r, Moment m) {}

    /** Whether what a line says is so; {@code m} are its words by group. */
    private interface Says {
        boolean so(Case c, Matcher m);
    }

    private static final String U = "UGX (-?[\\d,]+)";
    private static final String SHOP = "(Shop \\d+)";
    private static final String CHOSEN = "( in the shops chosen)?";
    private static final String DAY = "last (\\w+day)";

    private static long n(String s) {
        return Long.parseLong(s.replace(",", ""));
    }

    private static ShopDay shop(Case c, String name) {
        return c.r().shops().stream()
                .filter(s -> s.name().equals(name))
                .findFirst()
                .orElseThrow();
    }

    private static boolean moved(Case c, String shop, String now, String pct, String way, String day, String then) {
        ShopDay s = shop(c, shop);
        long a = s.salesMinor();
        long b = c.m().lastWeek().get(s.branchId());
        return n(now) == a
                && n(then) == b
                && way.equals(a > b ? "more" : "less")
                && Math.abs(Math.abs(a - b) * 100.0 / b - n(pct)) <= 0.5
                && day.equalsIgnoreCase(c.r().businessDate().getDayOfWeek().name());
    }

    private static List<Cancel> events(Report r, String kind) {
        return r.cancels().stream().filter(c -> c.kind().equals(kind)).toList();
    }

    private static boolean events(Case c, String kind, String least, String value) {
        List<Cancel> all = events(c.r(), kind);
        return n(value) == all.stream().mapToLong(Cancel::valueMinor).sum() && (least != null) == (all.size() >= 20);
    }

    private static boolean cancelled(Case c, String least, String count, String leastWorth, String value) {
        return n(count) == events(c.r(), "cancelled").size()
                && events(c, "cancelled", least, value)
                && events(c, "cancelled", leastWorth, value);
    }

    private static RunningOut stock(Case c, String item, String shop) {
        return c.r().runningOut().stream()
                .filter(o -> o.name().equals(item) && (o.shop().isEmpty() ? "a shop" : o.shop()).equals(shop))
                .findFirst()
                .orElseThrow();
    }

    private static boolean lasts(RunningOut o, String words) {
        return new BigDecimal(o.left()).signum() > 0
                && words.equals(
                        o.daysLeft() == 0
                                ? "less than a day"
                                : o.daysLeft() == 1 ? "about 1 day" : "about " + o.daysLeft() + " days");
    }

    private static boolean owes(Case c, String buyer, String owed, String late) {
        return c.r().owing().stream()
                .anyMatch(o -> o.name().equals(buyer) && o.owedMinor() == n(owed) && o.overdueMinor() == n(late));
    }

    private static boolean loss(Case c, String shop, String loss, String before) {
        ShopDay s = shop(c, shop);
        String left = c.m().creditWhenPaid()
                ? "expenses and unpaid credit sales"
                : s.expensesMinor() == 0 ? "expenses" : EveningText.money("UGX", s.expensesMinor()) + " of expenses";
        return -s.profitMinor() == n(loss) && n(loss) > 0 && before.equals(left);
    }

    private static boolean chosen(Case c, String words) {
        return c.m().someShops() == (words != null);
    }

    private static final Map<String, Says> SHAPES = new LinkedHashMap<>();

    static {
        SHAPES.put(
                "The profit shown for " + SHOP + " so far is " + U + " below zero, before (.+)\\.",
                (c, m) -> loss(c, m.group(1), m.group(2), m.group(3)));
        String than = ", (\\d+)% (more|less) than by then " + DAY + " \\(" + U + "\\)\\.";
        SHAPES.put(
                SHOP + "'s sales were " + U + " by 21:30" + than,
                (c, m) -> moved(c, m.group(1), m.group(2), m.group(3), m.group(4), m.group(5), m.group(6)));
        SHAPES.put(
                "By 21:30 sales at " + SHOP + " were " + U + than,
                (c, m) -> moved(c, m.group(1), m.group(2), m.group(3), m.group(4), m.group(5), m.group(6)));
        SHAPES.put(
                "No sales were recorded at " + SHOP + " by 21:30\\. By then " + DAY + " they were " + U + "\\.",
                (c, m) -> shop(c, m.group(1)).saleCount() == 0
                        && events(c.r(), "returned").stream()
                                .noneMatch(x -> x.shop().equals(m.group(1)))
                        && moved(c, m.group(1), "0", "100", "less", m.group(2), m.group(3)));
        SHAPES.put(
                "(At least )?(\\d+) sales? (?:was|were) cancelled, worth (at least )?" + U + "\\.",
                (c, m) -> cancelled(c, m.group(1), m.group(2), m.group(3), m.group(4)));
        SHAPES.put(
                "(At least )?(\\d+) sales?, worth (at least )?" + U + ", (?:was|were) cancelled\\.",
                (c, m) -> cancelled(c, m.group(1), m.group(2), m.group(3), m.group(4)));
        Says back = (c, m) -> events(c, "returned", m.group(1), m.group(2));
        SHAPES.put("Goods worth (at least )?" + U + " were taken back\\.", back);
        SHAPES.put("Buyers returned goods worth (at least )?" + U + "\\.", back);
        Says spent = (c, m) -> {
            ShopDay s = shop(c, m.group(1));
            return s.expensesMinor() == n(m.group(2))
                    && s.profitMinor() == n(m.group(3))
                    && s.profitMinor() >= 0
                    && s.expensesMinor() > s.profitMinor();
        };
        SHAPES.put(
                "Expenses at " + SHOP + " are " + U + " so far, more than the " + U + " of profit shown before them\\.",
                spent);
        SHAPES.put(
                SHOP + " has spent " + U + " so far, more than the " + U + " of profit shown before expenses\\.",
                spent);
        SHAPES.put(
                "The app shows no (Item \\d+) left at (a shop|Shop \\d+)\\.",
                (c, m) -> new BigDecimal(stock(c, m.group(1), m.group(2)).left()).signum() == 0);
        SHAPES.put(
                "(Item \\d+) at (a shop|Shop \\d+) will last (.+) at the usual pace\\.",
                (c, m) -> lasts(stock(c, m.group(1), m.group(2)), m.group(3)));
        SHAPES.put(
                "At the usual pace, (Item \\d+) at (a shop|Shop \\d+) will last (.+)\\.",
                (c, m) -> lasts(stock(c, m.group(1), m.group(2)), m.group(3)));
        SHAPES.put(
                "(Buyer \\d+) owes " + U + CHOSEN + ", all of it past due\\.",
                (c, m) -> chosen(c, m.group(3)) && owes(c, m.group(1), m.group(2), m.group(2)));
        SHAPES.put(
                "(Buyer \\d+) owes " + U + CHOSEN + ", and " + U + " of it is past due\\.",
                (c, m) -> chosen(c, m.group(3)) && owes(c, m.group(1), m.group(2), m.group(4)));
        SHAPES.put(
                U + " of the " + U + " (Buyer \\d+) owes" + CHOSEN + " is past due\\.",
                (c, m) -> chosen(c, m.group(4)) && owes(c, m.group(3), m.group(2), m.group(1)));
        SHAPES.put(
                U + " of the day's " + U + " in sales so far was on credit\\.",
                (c, m) -> credit(c, m.group(1), m.group(2)));
        SHAPES.put(
                "Of the day's " + U + " in sales so far, " + U + " was on credit\\.",
                (c, m) -> credit(c, m.group(2), m.group(1)));
        Says top = (c, m) -> c.r().topItems().stream()
                .allMatch(i ->
                        i.name().equals(m.group(1)) ? i.salesMinor() == n(m.group(2)) : i.salesMinor() < n(m.group(2)));
        SHAPES.put("(Item \\d+) has brought in the most so far, " + U + "\\.", top);
        SHAPES.put("The item that has sold most by value so far is (Item \\d+), " + U + "\\.", top);
    }

    /** A share of the sales: no way of paying hides what another sold. */
    private static boolean credit(Case c, String credit, String sales) {
        ShopDay t = c.r().total();
        return t.creditMinor() == n(credit)
                && t.salesMinor() == n(sales)
                && n(credit) <= n(sales)
                && t.cashMinor() >= 0
                && t.mobileMoneyMinor() >= 0
                && t.otherMinor() >= 0
                && events(c.r(), "returned").isEmpty();
    }

    private static long some(Random r, boolean minus) {
        long v = r.nextInt(6) == 0 ? 0 : (1 + r.nextInt(r.nextBoolean() ? 9 : 900)) * 1000L;
        return minus && r.nextInt(8) == 0 ? -v : v;
    }

    /** A day as the figures service gives it: each way of paying net of what was taken back, so any of them may be below zero. */
    static Case day(Random r) {
        LocalDate date = LocalDate.of(2026, 1, 1).plusDays(r.nextInt(400));
        List<ShopDay> shops = new ArrayList<>();
        Map<UUID, Long> lastWeek = new HashMap<>();
        List<Cancel> cancels = new ArrayList<>();
        for (int i = 1; i <= 1 + r.nextInt(4); i++) {
            boolean closed = r.nextInt(5) == 0;
            long[] by = new long[4];
            for (int k = 0; k < 4 && !closed; k++) {
                by[k] = r.nextInt(3) == 0 ? some(r, true) : 0;
            }
            long sales = by[0] + by[1] + by[2] + by[3];
            if (!closed && r.nextInt(5) == 0) {
                cancels.add(event("returned", "Shop " + i, some(r, false)));
            }
            UUID id = new UUID(0, i);
            if (r.nextInt(5) > 0) {
                lastWeek.put(id, some(r, true));
            }
            shops.add(new ShopDay(
                    id,
                    "Shop " + i,
                    sales,
                    closed ? 0 : 1 + r.nextInt(40),
                    by[0],
                    by[1],
                    by[2],
                    by[3],
                    some(r, true),
                    some(r, false),
                    List.of(),
                    0,
                    0,
                    some(r, true),
                    some(r, true),
                    new Compare(date.minusDays(1), some(r, false), 0),
                    new Compare(date.minusWeeks(1), some(r, false), 0)));
        }
        List<Item> items = new ArrayList<>();
        List<RunningOut> out = new ArrayList<>();
        List<Owing> owing = new ArrayList<>();
        for (int i = 1; i <= r.nextInt(5); i++) {
            items.add(new Item("Item " + i, "bag", "3.000", 1000 * (1 + r.nextInt(4))));
            out.add(new RunningOut(
                    r.nextInt(6) == 0 ? "" : "Shop " + (1 + r.nextInt(3)),
                    "Item " + i,
                    "bag",
                    Quantities.format(BigDecimal.valueOf(r.nextInt(3) * 500L, 3)),
                    r.nextInt(7)));
            long owed = 1000 * (1 + r.nextInt(500));
            owing.add(new Owing("Buyer " + i, owed, r.nextInt(3) == 0 ? owed : owed * r.nextInt(3) / 4, null));
        }
        items.sort((a, b) -> Long.compare(b.salesMinor(), a.salesMinor()));
        for (int i = 0; i < List.of(0, 1, 3, 20).get(r.nextInt(4)); i++) {
            cancels.add(event("cancelled", "Shop 1", some(r, false)));
        }
        for (int i = events(cancels, "returned"); i < List.of(0, 1, 3, 20).get(r.nextInt(4)); i++) {
            cancels.add(event("returned", "Shop 1", some(r, false)));
        }
        return new Case(
                new Report(
                        date,
                        "Demo Hardware",
                        "UGX",
                        "Africa/Kampala",
                        EveningReportService.total(shops, date),
                        shops,
                        items,
                        out,
                        owing,
                        List.of(),
                        cancels,
                        List.of(),
                        null,
                        null,
                        null,
                        List.of()),
                new Moment(AT, lastWeek, r.nextBoolean(), r.nextBoolean()));
    }

    private static int events(List<Cancel> all, String kind) {
        return (int) all.stream().filter(c -> c.kind().equals(kind)).count();
    }

    private static Cancel event(String kind, String shop, long value) {
        return new Cancel(kind, "S1", shop, Instant.EPOCH, "Test Seller", "Test Seller", "Wrong", value);
    }

    /** The sample report, held against its own whole last week: what the shops had sold by the same time. */
    static Moment moment(Report r) {
        Map<UUID, Long> lastWeek = new HashMap<>();
        r.shops().forEach(s -> lastWeek.put(s.branchId(), s.lastWeek().salesMinor()));
        return new Moment(AT, lastWeek, false, false);
    }

    private static List<String> lines(Report r) {
        return EveningLines.of(r, moment(r));
    }

    @Test
    void frRet121_everyLineIsTrueOfTheFiguresOfWhatItNames() {
        TreeSet<String> used = new TreeSet<>();
        for (int i = 0; i < 30_000; i++) {
            Case c = day(new Random(1378L + i));
            for (Point p : EveningLines.points(c.r(), c.m())) {
                List<String> shapes = new ArrayList<>();
                for (Map.Entry<String, Says> shape : SHAPES.entrySet()) {
                    Matcher m = Pattern.compile(shape.getKey()).matcher(p.text());
                    if (m.matches()) {
                        shapes.add(shape.getKey());
                        assertThat(shape.getValue().so(c, m)).as(p.text()).isTrue();
                    }
                }
                assertThat(shapes).as(p.text()).hasSize(1);
                used.addAll(shapes);
                assertThat(p.buyer()).as(p.text()).isEqualTo(p.text().contains("Buyer "));
            }
        }
        assertThat(used).as("every wording was met").containsExactlyInAnyOrderElementsOf(SHAPES.keySet());
    }

    @Test
    void whatWentWrongTodayComesFirstAndEachKindOnce() {
        assertThat(lines(EveningSamples.report()))
                .containsExactly(
                        "By 21:30 sales at Market Shop were UGX 480,000, 40% less than by then last Tuesday (UGX 800,000).",
                        "At the usual pace, Cable 2.5mm at Town Shop will last about 2 days.",
                        "UGX 250,000 of the UGX 600,000 Test Buyer 01 owes is past due.");
        for (int i = 0; i < 2_000; i++) {
            Case c = day(new Random(i));
            List<Point> points = EveningLines.points(c.r(), c.m());
            assertThat(points).extracting(Point::kind).doesNotHaveDuplicates();
        }
    }

    /** Money banked today may be yesterday's, and a banking may not be recorded yet: the page shows both figures, no line does. */
    @Test
    void nothingIsToldOfTheBanking() {
        Report r = EveningSamples.report();
        assertThat(EveningLines.points(
                        EveningSamples.with(
                                r,
                                List.of(r.shops().getFirst(), banked(r.shops().getLast(), 0))),
                        moment(r)))
                .extracting(Point::text)
                .noneMatch(l -> l.contains("bank"));
    }

    private static List<String> kinds(Report r) {
        return EveningLines.points(r, moment(r)).stream().map(Point::kind).toList();
    }

    private static ShopDay banked(ShopDay s, long banked) {
        return new ShopDay(
                s.branchId(),
                s.name(),
                s.salesMinor(),
                s.saleCount(),
                s.cashMinor(),
                s.mobileMoneyMinor(),
                s.creditMinor(),
                s.otherMinor(),
                s.profitMinor(),
                s.expensesMinor(),
                s.expenses(),
                s.savingsMinor(),
                s.cashExpectedMinor(),
                s.expectedToBankMinor(),
                banked,
                s.yesterday(),
                s.lastWeek());
    }

    @Test
    void theSameThingIsSaidInOtherWordsTheNextDay() {
        Report day = EveningSamples.report();
        assertThat(lines(day)).isEqualTo(lines(day));
        long both = 0;
        for (int i = 0; i < 200; i++) {
            both += day(new Random(i)).r().businessDate().toEpochDay() % 2;
        }
        assertThat(both).isBetween(50L, 150L);
    }

    @Test
    void aDayWithNothingSoldTellsOnlyWhatWasCancelledOrTakenBack() {
        Report none = EveningSamples.with(
                EveningSamples.report(), List.of(EveningSamples.shop("Town Shop", 0, 0, 0, 0, 0, 0, 900_000)));
        // The larger of the two comes first, and the sample's return is the larger.
        assertThat(kinds(none)).containsExactly("taken_back", "cancelled");
        assertThat(lines(EveningSamples.with(EveningSamples.report(), List.of())))
                .isEmpty();
    }

    /** The longest names and amounts: a name is cut, a figure never, and the line still fits the picture. */
    @Test
    void aLineAlwaysFitsWithItsFiguresWhole() {
        String word = "Supercalifragilisticexpialidocious ".repeat(5);
        for (int i = 0; i < 5_000; i++) {
            Case c = day(new Random(i));
            Report r = c.r();
            Map<UUID, Long> then = new HashMap<>();
            c.m().lastWeek().forEach((id, v) -> then.put(id, v * 9_999));
            Report big = new Report(
                    r.businessDate(),
                    r.businessName(),
                    r.currency(),
                    r.timezone(),
                    r.total(),
                    r.shops().stream()
                            .map(s -> new ShopDay(
                                    s.branchId(),
                                    word,
                                    s.salesMinor() * 9_999,
                                    s.saleCount(),
                                    s.cashMinor() * 9_999,
                                    s.mobileMoneyMinor() * 9_999,
                                    s.creditMinor() * 9_999,
                                    0,
                                    s.profitMinor() * 9_999,
                                    s.expensesMinor() * 9_999,
                                    List.of(),
                                    0,
                                    0,
                                    s.expectedToBankMinor() * 9_999,
                                    s.bankedMinor() * 9_999,
                                    s.yesterday(),
                                    new Compare(
                                            s.lastWeek().date(), s.lastWeek().salesMinor() * 9_999, 0)))
                            .toList(),
                    r.topItems(),
                    r.runningOut().stream()
                            .map(o -> new RunningOut(word, word, o.unit(), o.left(), o.daysLeft()))
                            .toList(),
                    r.owing().stream()
                            .map(o -> new Owing(word, o.owedMinor() * 9_999, o.overdueMinor() * 9_999, null))
                            .toList(),
                    List.of(),
                    r.cancels(),
                    List.of(),
                    null,
                    null,
                    null,
                    List.of());
            for (Point p : EveningLines.points(big, new Moment(AT, then, i % 2 == 0, true))) {
                assertThat(p.text())
                        .hasSizeLessThanOrEqualTo(EveningLines.MAX_CHARS)
                        .endsWith(".");
                if (p.text().contains("Super")) {
                    assertThat(p.text()).contains("Supercalifragilistice...");
                }
            }
        }
    }

    @Test
    void aNameIsOneLineAndNeverHalfACharacter() {
        assertThat(EveningLines.name("  Town \n Shop ", "a shop")).isEqualTo("Town Shop");
        assertThat(EveningLines.name(null, "a buyer")).isEqualTo("a buyer");
        String faces = new String(Character.toChars(0x1F600)).repeat(40);
        assertThat(EveningLines.name(faces, "")
                        .codePoints()
                        .filter(c -> c == 0x1F600)
                        .count())
                .isEqualTo(EveningLines.NAME - 3L);
    }

    private static ShopDay sold(String name, long count, long cash, long credit, long profit, long expenses) {
        return new ShopDay(
                UUID.nameUUIDFromBytes(name.getBytes()),
                name,
                cash + credit,
                count,
                cash,
                0,
                credit,
                0,
                profit,
                expenses,
                List.of(),
                0,
                0,
                0,
                0,
                new Compare(EveningSamples.DAY.minusDays(1), 0, 0),
                new Compare(EveningSamples.DAY.minusWeeks(1), 800_000, 0));
    }

    private static Report only(ShopDay shop, List<RunningOut> out, List<Cancel> cancels) {
        return new Report(
                EveningSamples.DAY,
                "Demo Hardware",
                "UGX",
                "Africa/Kampala",
                EveningReportService.total(List.of(shop), EveningSamples.DAY),
                List.of(shop),
                List.of(),
                out,
                List.of(),
                List.of(),
                cancels,
                List.of(),
                null,
                null,
                null,
                List.of());
    }

    /** The cases of the review of pull request #1379, each with the figures it gave. */
    @Test
    void theReviewsCasesAreToldAsTheyAre() {
        // Nothing left, as the service writes it.
        assertThat(lines(only(
                        sold("Town Shop", 9, 900_000, 0, 200_000, 0),
                        List.of(new RunningOut("Town Shop", "cement", "bag", "0.000", 0)),
                        List.of())))
                .contains("The app shows no cement left at Town Shop.");
        // Five sales, all taken back: never "no sales".
        assertThat(lines(only(
                        sold("Market Shop", 5, 0, 0, 0, 0),
                        List.of(),
                        List.of(event("returned", "Market Shop", 500_000)))))
                .contains(
                        "By 21:30 sales at Market Shop were UGX 0, 100% less than by then last Tuesday (UGX 800,000).")
                .noneMatch(l -> l.contains("No sales"));
        // Goods taken back that day hide behind the net: no share on credit is told.
        Report credit = only(sold("Town Shop", 3, 0, 200_000, 50_000, 0), List.of(), List.of());
        assertThat(lines(credit)).contains("Of the day's UGX 200,000 in sales so far, UGX 200,000 was on credit.");
        assertThat(kinds(only(credit.shops().getFirst(), List.of(), List.of(event("returned", "Town Shop", 50_000)))))
                .doesNotContain("credit");
        // Nothing recorded is not nothing sold: a phone may send its sales later.
        assertThat(EveningLines.points(
                        only(
                                sold("Town Shop", 0, 0, 0, 0, 0),
                                List.of(),
                                List.of(event("cancelled", "Town Shop", 1_000))),
                        moment(credit)))
                .extracting(Point::kind)
                .containsExactly("cancelled");
        // The profit is the report's own figure, told with what it leaves out.
        Report below = only(sold("Town Shop", 9, 900_000, 0, -5_000, 300_000), List.of(), List.of());
        assertThat(lines(below).getFirst())
                .isEqualTo(
                        "The profit shown for Town Shop so far is UGX 5,000 below zero, before UGX 300,000 of expenses.");
        assertThat(EveningLines.of(below, new Moment(AT, Map.of(), true, false)).getFirst())
                .isEqualTo(
                        "The profit shown for Town Shop so far is UGX 5,000 below zero, before expenses and unpaid credit"
                                + " sales.");
    }

    @Test
    void aShopWhoseHoursOfLastWeekAreNotKnownIsNotCompared() {
        Report r = EveningSamples.report();
        assertThat(EveningLines.points(r, new Moment(AT, Map.of(), false, false)))
                .extracting(Point::kind)
                .doesNotContain("fall", "rise");
    }
}
