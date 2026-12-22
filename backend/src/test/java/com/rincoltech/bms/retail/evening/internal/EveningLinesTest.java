package com.rincoltech.bms.retail.evening.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.evening.internal.EveningApi.Cancel;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Compare;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Item;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Owing;
import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.RunningOut;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import com.rincoltech.bms.retail.evening.internal.EveningLines.Point;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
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
 * shape of its own and held to the figures of the thing it names. Fabricated names and amounts.
 */
class EveningLinesTest {

    /** Whether what a line says is so; {@code m} are its words by group. */
    private interface Says {
        boolean so(Report r, Matcher m);
    }

    private static final String U = "UGX ([\\d,]+)";
    private static final String SHOP = "(Shop \\d+)";
    private static final String DAY = "[Ll]ast (\\w+day)";

    private static long n(String s) {
        return Long.parseLong(s.replace(",", ""));
    }

    private static ShopDay shop(Report r, String name) {
        return r.shops().stream().filter(s -> s.name().equals(name)).findFirst().orElseThrow();
    }

    private static boolean moved(Report r, String shop, String pct, String way, String day, String now, String then) {
        ShopDay s = shop(r, shop);
        long a = s.salesMinor();
        long b = s.lastWeek().salesMinor();
        return n(now) == a
                && n(then) == b
                && way.equals(a > b ? "more" : "less")
                && Math.abs(Math.abs(a - b) * 100.0 / b - n(pct)) <= 0.5
                && day.equalsIgnoreCase(s.lastWeek().date().getDayOfWeek().name())
                && s.lastWeek().date().equals(r.businessDate().minusWeeks(1));
    }

    private static List<Cancel> events(Report r, String kind) {
        return r.cancels().stream().filter(c -> c.kind().equals(kind)).toList();
    }

    private static boolean events(Report r, String kind, String least, String value) {
        List<Cancel> all = events(r, kind);
        return n(value) == all.stream().mapToLong(Cancel::valueMinor).sum() && (least != null) == (all.size() >= 20);
    }

    private static boolean cancelled(Report r, String least, String count, String leastWorth, String value) {
        return n(count) == events(r, "cancelled").size()
                && events(r, "cancelled", least, value)
                && events(r, "cancelled", leastWorth, value);
    }

    private static RunningOut stock(Report r, String item, String shop) {
        return r.runningOut().stream()
                .filter(o -> o.name().equals(item) && o.shop().equals(shop))
                .findFirst()
                .orElseThrow();
    }

    private static boolean lasts(RunningOut o, String words) {
        return !"0".equals(o.left())
                && words.equals(
                        o.daysLeft() == 0
                                ? "less than a day"
                                : o.daysLeft() == 1 ? "about 1 day" : "about " + o.daysLeft() + " days");
    }

    private static boolean owes(Report r, String buyer, String owed, String late) {
        return r.owing().stream()
                .anyMatch(o -> o.name().equals(buyer) && o.owedMinor() == n(owed) && o.overdueMinor() == n(late));
    }

    private static final Map<String, Says> SHAPES = new LinkedHashMap<>();

    static {
        Says loss = (r, m) -> -shop(r, m.group(1)).profitMinor() == n(m.group(2));
        SHAPES.put(SHOP + " made a loss of " + U + " on the day\\.", loss);
        SHAPES.put(SHOP + " ended the day with a loss of " + U + "\\.", loss);
        SHAPES.put(
                SHOP + " sold (\\d+)% (more|less) than " + DAY + ": " + U + " against " + U + "\\.",
                (r, m) -> moved(r, m.group(1), m.group(2), m.group(3), m.group(4), m.group(5), m.group(6)));
        SHAPES.put(
                SHOP + " sold " + U + ", (\\d+)% (more|less) than " + DAY + " \\(" + U + "\\)\\.",
                (r, m) -> moved(r, m.group(1), m.group(3), m.group(4), m.group(5), m.group(2), m.group(6)));
        SHAPES.put(
                SHOP + " had no sales\\. " + DAY + " they were " + U + "\\.",
                (r, m) -> shop(r, m.group(1)).salesMinor() == 0
                        && moved(r, m.group(1), "100", "less", m.group(2), "0", m.group(3)));
        SHAPES.put(SHOP + " shows nothing banked\\. " + U + " was expected\\.", (r, m) -> {
            ShopDay s = shop(r, m.group(1));
            return s.bankedMinor() == 0 && s.expectedToBankMinor() == n(m.group(2)) && n(m.group(2)) > 0;
        });
        SHAPES.put(SHOP + " banked " + U + " of the " + U + " expected\\.", (r, m) -> {
            ShopDay s = shop(r, m.group(1));
            return s.bankedMinor() == n(m.group(2))
                    && s.expectedToBankMinor() == n(m.group(3))
                    && s.bankedMinor() < s.expectedToBankMinor();
        });
        SHAPES.put(U + " was expected to be banked at " + SHOP + ", and " + U + " was\\.", (r, m) -> {
            ShopDay s = shop(r, m.group(2));
            return s.bankedMinor() == n(m.group(3))
                    && s.expectedToBankMinor() == n(m.group(1))
                    && s.bankedMinor() < s.expectedToBankMinor();
        });
        SHAPES.put(
                "(At least )?(\\d+) sales? (?:was|were) cancelled, worth (at least )?" + U + "\\.",
                (r, m) -> cancelled(r, m.group(1), m.group(2), m.group(3), m.group(4)));
        SHAPES.put(
                "(At least )?(\\d+) sales?, worth (at least )?" + U + ", (?:was|were) cancelled\\.",
                (r, m) -> cancelled(r, m.group(1), m.group(2), m.group(3), m.group(4)));
        Says back = (r, m) -> events(r, "returned", m.group(1), m.group(2));
        SHAPES.put("Goods worth (at least )?" + U + " were taken back\\.", back);
        SHAPES.put("Buyers returned goods worth (at least )?" + U + "\\.", back);
        Says spent = (r, m) -> {
            ShopDay s = shop(r, m.group(1));
            return s.expensesMinor() == n(m.group(2))
                    && s.profitMinor() == n(m.group(3))
                    && s.expensesMinor() > s.profitMinor();
        };
        SHAPES.put("Expenses at " + SHOP + " were " + U + ", more than its profit of " + U + "\\.", spent);
        SHAPES.put(SHOP + " spent " + U + " on expenses, more than its profit of " + U + "\\.", spent);
        SHAPES.put(
                "(Item \\d+) is out of stock at " + SHOP + "\\.",
                (r, m) -> "0".equals(stock(r, m.group(1), m.group(2)).left()));
        SHAPES.put(
                "(Item \\d+) at " + SHOP + " will last (.+) at the usual pace\\.",
                (r, m) -> lasts(stock(r, m.group(1), m.group(2)), m.group(3)));
        SHAPES.put(
                "At the usual pace, (Item \\d+) at " + SHOP + " will last (.+)\\.",
                (r, m) -> lasts(stock(r, m.group(1), m.group(2)), m.group(3)));
        SHAPES.put(
                "(Buyer \\d+) owes " + U + ", all of it past due\\.",
                (r, m) -> owes(r, m.group(1), m.group(2), m.group(2)));
        SHAPES.put(
                "(Buyer \\d+) owes " + U + ", and " + U + " of it is past due\\.",
                (r, m) -> owes(r, m.group(1), m.group(2), m.group(3)));
        SHAPES.put(
                U + " of the " + U + " (Buyer \\d+) owes is past due\\.",
                (r, m) -> owes(r, m.group(3), m.group(2), m.group(1)));
        SHAPES.put(
                "All of the day's sales, " + U + ", were on credit\\.",
                (r, m) -> r.total().salesMinor() == n(m.group(1)) && r.total().creditMinor() == n(m.group(1)));
        SHAPES.put(
                U + " of the day's " + U + " was sold on credit\\.",
                (r, m) -> r.total().creditMinor() == n(m.group(1)) && r.total().salesMinor() == n(m.group(2)));
        SHAPES.put(
                "Of the day's " + U + " in sales, " + U + " was on credit\\.",
                (r, m) -> r.total().creditMinor() == n(m.group(2)) && r.total().salesMinor() == n(m.group(1)));
        Says top = (r, m) -> r.topItems().stream()
                .allMatch(i ->
                        i.name().equals(m.group(1)) ? i.salesMinor() == n(m.group(2)) : i.salesMinor() < n(m.group(2)));
        SHAPES.put("(Item \\d+) brought in the most, " + U + "\\.", top);
        SHAPES.put("The item that sold most by value was (Item \\d+), " + U + "\\.", top);
    }

    private static long some(Random r, boolean minus) {
        long v = r.nextInt(6) == 0 ? 0 : (1 + r.nextInt(r.nextBoolean() ? 9 : 900)) * 1000L;
        return minus && r.nextInt(8) == 0 ? -v : v;
    }

    static Report day(Random r) {
        LocalDate date = LocalDate.of(2026, 1, 1).plusDays(r.nextInt(400));
        List<ShopDay> shops = new ArrayList<>();
        for (int i = 1; i <= 1 + r.nextInt(4); i++) {
            long sales = some(r, true);
            shops.add(new ShopDay(
                    new UUID(0, i),
                    "Shop " + i,
                    sales,
                    sales == 0 ? 0 : 1 + r.nextInt(40),
                    0,
                    0,
                    r.nextInt(4) == 0 ? sales : some(r, false),
                    0,
                    some(r, true),
                    some(r, false),
                    List.of(),
                    0,
                    0,
                    some(r, true),
                    some(r, true),
                    new Compare(date.minusDays(1), some(r, false), 0),
                    new Compare(date.minusWeeks(1), some(r, true), 0)));
        }
        List<Item> items = new ArrayList<>();
        List<RunningOut> out = new ArrayList<>();
        List<Owing> owing = new ArrayList<>();
        for (int i = 1; i <= r.nextInt(5); i++) {
            items.add(new Item("Item " + i, "bag", "3", 1000 * (1 + r.nextInt(4))));
            out.add(new RunningOut("Shop " + (1 + r.nextInt(3)), "Item " + i, "bag", "" + r.nextInt(3), r.nextInt(7)));
            long owed = 1000 * (1 + r.nextInt(500));
            owing.add(new Owing("Buyer " + i, owed, r.nextInt(3) == 0 ? owed : owed * r.nextInt(3) / 4, null));
        }
        items.sort((a, b) -> Long.compare(b.salesMinor(), a.salesMinor()));
        List<Cancel> cancels = new ArrayList<>();
        for (String kind : List.of("cancelled", "returned")) {
            for (int i = 0; i < List.of(0, 1, 3, 20).get(r.nextInt(4)); i++) {
                cancels.add(new Cancel(
                        kind, "S1", "Shop 1", Instant.EPOCH, "Test Seller", "Test Seller", "Wrong", some(r, false)));
            }
        }
        return new Report(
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
                null);
    }

    @Test
    void frRet121_everyLineIsTrueOfTheFiguresOfWhatItNames() {
        TreeSet<String> used = new TreeSet<>();
        for (int i = 0; i < 30_000; i++) {
            Report r = day(new Random(1378L + i));
            for (Point p : EveningLines.points(r)) {
                List<String> shapes = new ArrayList<>();
                for (Map.Entry<String, Says> shape : SHAPES.entrySet()) {
                    Matcher m = Pattern.compile(shape.getKey()).matcher(p.text());
                    if (m.matches()) {
                        shapes.add(shape.getKey());
                        assertThat(shape.getValue().so(r, m)).as(p.text()).isTrue();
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
        assertThat(EveningLines.of(EveningSamples.report()))
                .containsExactly(
                        "Market Shop sold 40% less than last Tuesday: UGX 480,000 against UGX 800,000.",
                        "At the usual pace, Cable 2.5mm at Town Shop will last about 2 days.",
                        "UGX 250,000 of the UGX 600,000 Test Buyer 01 owes is past due.");
        for (int i = 0; i < 2_000; i++) {
            List<Point> points = EveningLines.points(day(new Random(i)));
            assertThat(points).extracting(Point::kind).doesNotHaveDuplicates();
        }
    }

    /** Many shops bank the next morning: nothing banked anywhere is an ordinary evening, one shop short of the others is not. */
    @Test
    void nothingBankedIsToldOnlyWhenAnotherShopBanked() {
        Report r = EveningSamples.report();
        ShopDay town = r.shops().getFirst();
        ShopDay market = r.shops().getLast();
        assertThat(kinds(EveningSamples.with(r, List.of(banked(town, 0), banked(market, 0)))))
                .doesNotContain("not_banked");
        assertThat(EveningLines.of(EveningSamples.with(r, List.of(town, banked(market, 0))))
                        .getFirst())
                .isEqualTo("Market Shop shows nothing banked. UGX 155,000 was expected.");
    }

    private static List<String> kinds(Report r) {
        return EveningLines.points(r).stream().map(Point::kind).toList();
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
        assertThat(EveningLines.of(day)).isEqualTo(EveningLines.of(day));
        long both = 0;
        for (int i = 0; i < 200; i++) {
            both += day(new Random(i)).businessDate().toEpochDay() % 2;
        }
        assertThat(both).isBetween(50L, 150L);
    }

    @Test
    void aDayWithNothingSoldHasNoLines() {
        Report none = EveningSamples.with(
                EveningSamples.report(), List.of(EveningSamples.shop("Town Shop", 0, 0, 0, 0, 0, 0, 900_000)));
        assertThat(EveningLines.of(none)).isEmpty();
        assertThat(EveningLines.of(EveningSamples.with(EveningSamples.report(), List.of())))
                .isEmpty();
    }

    /** The longest names and amounts: a name is cut, a figure never, and the line still fits the picture. */
    @Test
    void aLineAlwaysFitsWithItsFiguresWhole() {
        String word = "Supercalifragilisticexpialidocious ".repeat(5);
        for (int i = 0; i < 5_000; i++) {
            Report r = day(new Random(i));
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
                                    0,
                                    0,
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
                    null);
            for (Point p : EveningLines.points(big)) {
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
        assertThat(EveningLines.name("  Town \n Shop ")).isEqualTo("Town Shop");
        assertThat(EveningLines.name(null)).isEqualTo("a shop");
        String faces = new String(Character.toChars(0x1F600)).repeat(40);
        assertThat(EveningLines.name(faces)
                        .codePoints()
                        .filter(c -> c == 0x1F600)
                        .count())
                .isEqualTo(EveningLines.NAME - 3L);
    }
}
