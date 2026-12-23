package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.lending.advisor.internal.AskFound.Line;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Row;
import com.rincoltech.bms.lending.advisor.internal.AskLookups.Args;
import com.rincoltech.bms.lending.advisor.internal.MadeUpLender.Loan;
import com.rincoltech.bms.lending.insights.LendingPerformance.Figures;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Unpaid;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Random;
import java.util.UUID;
import java.util.function.Predicate;
import java.util.function.ToLongFunction;
import java.util.regex.Matcher;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

/**
 * Every sentence the assistant can show, read back against made-up businesses (issue #1393, FR-AIA-19). The reader below takes a
 * sentence apart and works each figure, count, person, day and claim out again from the raw instalments and payments, with sums of its
 * own; a sentence of a shape it does not know fails. So a new sentence cannot be added without saying what makes it true.
 *
 * <p>It is read against the whole truth: every branch and officer, and the loans that were on paper before the business came to BMS.
 * Only a sentence that says how far it goes ("At Lakeside, ...", "As far as BMS knows, ...") is read against that part.
 */
class AskLookupsTest {

    private static final LocalDate TODAY = MadeUpLender.TODAY;
    private static final String U = "UGX ([\\d,]+)";
    private static final String M = "\\{M:([0-9a-f-]{36})\\}";
    private static final String O = "\\{O:([0-9a-f-]{36})\\}";
    private static final String B = "\\{B:([0-9a-f-]{36})\\}";
    private static final String AT = "(?: at \\{B:([0-9a-f-]{36})\\})?(?: with \\{O:([0-9a-f-]{36})\\})?";
    private static final String N = "([\\d,]+)";
    private static final String SHARE = "(less than 1%|more than 99%|\\d+%)";
    private static final String DAY = "(\\d{1,2} [A-Z][a-z]+(?: \\d{4})?)";
    private static final String WHEN = "(.+?)";

    // ---- The books --------------------------------------------------------------------------------------------------

    private static MadeUpLender random(int seed) {
        Random r = new Random(seed);
        MadeUpLender b = MadeUpLender.filled(
                "random " + seed,
                1 + r.nextInt(3),
                1 + r.nextInt(4),
                1 + r.nextInt(30),
                r.nextBoolean() ? Pattern.WEEKLY : Pattern.MONTHLY,
                new int[] {r.nextInt(80), r.nextInt(30), r.nextInt(40), 10},
                seed);
        if (r.nextInt(4) == 0) {
            b.completeSince = TODAY.minusDays(r.nextInt(120));
            List<UUID> members = List.copyOf(b.memberBranch.keySet());
            for (int i = 0; i < 4; i++) {
                LocalDate on = b.completeSince.minusDays(30 + r.nextInt(60));
                b.onPaper(
                        members.get(r.nextInt(members.size())),
                        b.officers.get(r.nextInt(b.officers.size())),
                        300_000,
                        on);
            }
        }
        if (r.nextInt(3) == 0) {
            b.sees = new java.util.HashSet<>(b.places.subList(0, 1 + r.nextInt(b.places.size())));
            if (b.sees.size() == b.places.size()) {
                b.sees = null;
            }
        }
        if (r.nextInt(6) == 0) {
            b.own = b.officers.getLast();
        }
        if (r.nextInt(4) == 0) {
            b.expenses.clear();
        }
        if (r.nextInt(3) == 0) {
            // Ties: the same loan to several people.
            UUID place = b.places.getFirst();
            int ties = 2 + r.nextInt(4);
            for (int i = 0; i < ties; i++) {
                b.lend(
                        b.member("Tied Number" + i, place),
                        b.officers.getFirst(),
                        MadeUpBook.loan(i, 9_000_000, 1000, Pattern.MONTHLY, 4, TODAY.minusDays(40)));
            }
        }
        return b;
    }

    private final MadeUpLender[] now = new MadeUpLender[1];

    /** What the sentence being read may speak of. */
    private List<Loan> world = List.of();

    /** The branch the heading of the list being read named, or null. */
    private String heading;

    private boolean recorded;
    private Predicate<UUID> place = p -> true;

    private void whole() {
        recorded = false;
        place = p -> true;
        world = new ArrayList<>(now[0].loans);
        world.addAll(now[0].paper);
    }

    private static final java.util.regex.Pattern COVER =
            java.util.regex.Pattern.compile("^(?:Your full records start only on " + DAY
                    + "\\. |There is no loan in BMS yet\\. )?(As far as BMS knows, )?(?:(?i:at) \\{B:([0-9a-f-]{36})\\}, |(?i:in the branches you can see), |(?i:in all your branches), |(?i:among the loans you can see), )?(.*?)(?: Your full records start only on "
                    + DAY + "\\.| There is no loan in BMS yet\\.)?$");

    /** Narrows what is read to what the sentence says it speaks of, and gives the sentence without those words. */
    private String covered(String text) {
        whole();
        Matcher m = COVER.matcher(text);
        assertThat(m.matches()).isTrue();
        String since = m.group(1) != null ? m.group(1) : m.group(5);
        if (m.group(2) != null) {
            assertThat(since == null ? null : day(since))
                    .as(now[0].name + ": " + text)
                    .isEqualTo(now[0].completeSince);
            recorded = true;
            world.removeAll(now[0].paper);
        }
        String lower = text.toLowerCase(Locale.ROOT);
        if (m.group(3) != null) {
            place = p -> p.toString().equals(m.group(3));
        } else if (lower.contains("in the branches you can see, ")) {
            place = p -> now[0].sees != null && now[0].sees.contains(p);
        }
        world.removeIf(l -> !place.test(l.branch()));
        if (lower.contains("among the loans you can see, ")) {
            world.removeIf(l -> now[0].own != null && !now[0].own.equals(l.officer())
                    || now[0].sees != null && !now[0].sees.contains(l.branch()));
        }
        String rest = m.group(4);
        return Character.toUpperCase(rest.charAt(0)) + rest.substring(1);
    }

    private List<Loan> running(String branch, String officer) {
        return world.stream()
                .filter(l -> branch == null || l.branch().toString().equals(branch))
                .filter(l -> officer == null || l.officer().toString().equals(officer))
                .filter(l -> l.lent().unpaid(TODAY).stream().anyMatch(u -> u.minor() > 0) && l.writtenOffOn() == null)
                .toList();
    }

    private static long owed(Loan l) {
        return l.lent().unpaid(TODAY).stream().mapToLong(Unpaid::minor).sum();
    }

    private static long late(Loan l) {
        return l.lent().unpaid(TODAY).stream()
                .filter(u -> u.due().isBefore(TODAY))
                .mapToLong(Unpaid::minor)
                .sum();
    }

    private static int days(Loan l) {
        return l.lent().unpaid(TODAY).stream()
                .filter(u -> u.due().isBefore(TODAY) && u.minor() > 0)
                .mapToInt(u -> (int) ChronoUnit.DAYS.between(u.due(), TODAY))
                .max()
                .orElse(0);
    }

    private static long due(Loan l, LocalDate from, LocalDate to) {
        return l.lent().unpaid(TODAY).stream()
                .filter(u -> !u.due().isBefore(from) && !u.due().isAfter(to))
                .mapToLong(Unpaid::minor)
                .sum();
    }

    private static long paid(Loan l, LocalDate from, LocalDate to) {
        return l.lent().paid().stream()
                .filter(p -> !p.on().isBefore(from) && !p.on().isAfter(to))
                .mapToLong(MadeUpBook.Paid::minor)
                .sum();
    }

    private static long sum(List<Loan> loans, ToLongFunction<Loan> of) {
        return loans.stream().mapToLong(of).sum();
    }

    private static Map<UUID, Long> by(List<Loan> loans, ToLongFunction<Loan> of) {
        Map<UUID, Long> out = new LinkedHashMap<>();
        loans.forEach(l -> out.merge(l.member(), of.applyAsLong(l), Long::sum));
        out.values().removeIf(v -> v == 0);
        return out;
    }

    // ---- Reading ----------------------------------------------------------------------------------------------------

    private static long money(String s) {
        return Long.parseLong(s.replace(",", ""));
    }

    private static String share(long part, long whole) {
        double p = part * 100.0 / whole;
        return part == whole ? "100%" : p < 0.5 ? "less than 1%" : p >= 99.5 ? "more than 99%" : Math.round(p) + "%";
    }

    private static final DateTimeFormatter D = DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.UK);

    /** A day as written: with no year it is the nearest day of that name. */
    private static LocalDate day(String s) {
        if (s.matches(".*\\d{4}")) {
            return LocalDate.parse(s, D);
        }
        return java.util.stream.IntStream.rangeClosed(TODAY.getYear() - 1, TODAY.getYear() + 1)
                .mapToObj(y -> LocalDate.parse(s + " " + y, D))
                .min(Comparator.comparingLong(d -> Math.abs(ChronoUnit.DAYS.between(d, TODAY))))
                .orElseThrow();
    }

    private static final java.util.regex.Pattern SPAN = java.util.regex.Pattern.compile(
            "(\\d{1,2}(?: [A-Z][a-z]+)?(?: \\d{4})?) to (\\d{1,2} [A-Z][a-z]+(?: \\d{4})?)$");

    /** The first and last day of the words of a period: the dates in it are what counts, whatever stands before them. */
    private static LocalDate[] when(String words) {
        Matcher m = SPAN.matcher(words);
        if (m.find()) {
            LocalDate to = day(m.group(2));
            String first = m.group(1);
            LocalDate from = first.matches("\\d{1,2}")
                    ? to.withDayOfMonth(Integer.parseInt(first))
                    : first.matches(".*\\d{4}")
                            ? day(first)
                            : day(first + " " + to.getYear()).isAfter(to)
                                    ? day(first)
                                    : day(first + " " + to.getYear());
            return new LocalDate[] {from, to};
        }
        m = java.util.regex.Pattern.compile("^in ([A-Z][a-z]+ \\d{4})$").matcher(words);
        if (m.find()) {
            LocalDate from = LocalDate.parse("1 " + m.group(1), D);
            return new LocalDate[] {from, from.withDayOfMonth(from.lengthOfMonth())};
        }
        m = java.util.regex.Pattern.compile("^in the whole of (\\d{4})$").matcher(words);
        if (m.find()) {
            int y = Integer.parseInt(m.group(1));
            return new LocalDate[] {LocalDate.of(y, 1, 1), LocalDate.of(y, 12, 31)};
        }
        m = java.util.regex.Pattern.compile(DAY + "$").matcher(words);
        assertThat(m.find()).as("days in: " + words).isTrue();
        return new LocalDate[] {day(m.group(1)), day(m.group(1))};
    }

    private record Shape(java.util.regex.Pattern pattern, Predicate<Matcher> holds) {}

    private final List<Shape> shapes = new ArrayList<>();

    private void shape(String regex, Predicate<Matcher> holds) {
        shapes.add(new Shape(java.util.regex.Pattern.compile("^" + regex + "$"), holds));
    }

    /** The line has the note that costs of no branch are not counted. */
    private boolean leftOut;

    /** What one branch made is told without the costs of no branch, and says so; of the whole business it never does. */
    private boolean costs(String branch) {
        return leftOut == (branch != null || !now[0].places.stream().allMatch(place));
    }

    private void read(String said) {
        String text = covered(said);
        boolean known = false;
        for (Shape s : shapes) {
            Matcher m = s.pattern().matcher(text);
            if (m.matches()) {
                known = true;
                assertThat(s.holds().test(m))
                        .as("%s: \"%s\" by %s", now[0].name, said, s.pattern())
                        .isTrue();
            }
        }
        assertThat(known).as("%s: no reader for \"%s\"", now[0].name, said).isTrue();
    }

    private static boolean eq(Object a, Object b) {
        return Objects.equals(a, b);
    }

    private static int count(String s) {
        return Integer.parseInt(s.replace(",", ""));
    }

    private static final Map<String, Integer> NONE = Map.of("none", 0);

    private static int number(String s) {
        return NONE.getOrDefault(s, -1) == 0 ? 0 : count(s);
    }

    /** "That is X more than from .. (Y)." and its other forms, or nothing at all when the book was not held then. */
    private boolean against(String tail, long is, LocalDate[] days, ToLongFunction<LocalDate[]> of) {
        LocalDate[] b = AskLookups.before(days[0], days[1]);
        boolean held = now[0].completeSince != null && !now[0].completeSince.isAfter(b[0]);
        if (tail.startsWith(" It is too early to compare: your full records start only on ")) {
            return !held && !recorded && tail.endsWith(" " + AskWhen.day(now[0].completeSince, TODAY) + ".");
        }
        if (tail.isEmpty()) {
            // A day that is not over is not compared.
            return !held || days[0].equals(TODAY);
        }
        if (recorded || days[0].equals(TODAY)) {
            return false;
        }
        long was = of.applyAsLong(b);
        Matcher m = java.util.regex.Pattern.compile(
                        "^ That is " + U + " (more|less) than (?:from|on) (.+) \\(" + U + "\\)\\.$")
                .matcher(tail);
        if (m.matches()) {
            LocalDate[] d = when(m.group(3));
            return held
                    && eq(d[0], b[0])
                    && eq(d[1], b[1])
                    && money(m.group(4)) == was
                    && money(m.group(1)) == Math.abs(is - was)
                    && m.group(2).equals(is > was ? "more" : "less");
        }
        m = java.util.regex.Pattern.compile("^ (That is the same as|There was nothing|It was also nothing|It was " + U
                        + ") (?:from|on) (.+)\\.$")
                .matcher(tail);
        if (!m.matches()) {
            return false;
        }
        LocalDate[] d = when(m.group(3));
        boolean right = m.group(1).startsWith("That is the same")
                ? was == is && is != 0
                : m.group(1).startsWith("It was UGX")
                        ? is == 0 && money(m.group(2)) == was && was > 0
                        : was == 0 && (m.group(1).contains("also") == (is == 0));
        return held && right && eq(d[0], b[0]) && eq(d[1], b[1]);
    }

    private boolean most(String who, String amount, String loans, String share, Map<UUID, Long> of, List<Loan> rows) {
        long top = of.values().stream().mapToLong(Long::longValue).max().orElseThrow();
        long whole = of.values().stream().mapToLong(Long::longValue).sum();
        UUID id = UUID.fromString(who);
        return of.get(id) == top
                && money(amount) == top
                && of.values().stream().filter(v -> v == top).count() == 1
                && share(top, whole).equals(share)
                && (loans == null)
                        == (rows.stream().filter(l -> l.member().equals(id)).count() == 1);
    }

    private List<Loan> lateOnes(String b, String o) {
        return running(b, o).stream().filter(l -> late(l) > 0).toList();
    }

    {
        // Late loans
        shape(
                "(?:(\\d+) of your " + N + " running loans|All " + N
                        + " running loans|(Both) running loans|Your 1 running loan)" + AT + " (?:is|are) late: " + U
                        + ", or " + SHARE + " of what is owed on (?:it|them|the (\\d+))\\.",
                m -> {
                    List<Loan> all = running(m.group(5), m.group(6));
                    List<Loan> late = lateOnes(m.group(5), m.group(6));
                    return (m.group(1) != null
                                    ? count(m.group(1)) == late.size()
                                            && count(m.group(2)) == all.size()
                                            && count(m.group(9)) == all.size()
                                            && late.size() < all.size()
                                    : late.size() == all.size()
                                            && all.size()
                                                    == (m.group(4) != null
                                                            ? 2
                                                            : m.group(3) == null ? 1 : count(m.group(3))))
                            && money(m.group(7)) == sum(late, AskLookupsTest::late)
                            && m.group(8)
                                    .equals(share(sum(late, AskLookupsTest::late), sum(all, AskLookupsTest::owed)));
                });
        shape(
                "Not everyone has paid" + AT
                        + ": (?:every running loan is late|(\\d+) of your (\\d+) running loans (?:is|are) late), " + U
                        + " in all\\.",
                m -> {
                    List<Loan> all = running(m.group(1), m.group(2));
                    List<Loan> late = lateOnes(m.group(1), m.group(2));
                    return (m.group(3) == null
                                    ? late.size() == all.size()
                                    : count(m.group(3)) == late.size() && count(m.group(4)) == all.size())
                            && money(m.group(5)) == sum(late, AskLookupsTest::late);
                });
        shape(
                "No loan" + AT + " is late: (?:the 1 running loan is|all " + N
                        + " running loans are|(both) running loans are) paid up to yesterday\\.",
                m -> lateOnes(m.group(1), m.group(2)).isEmpty()
                        && running(m.group(1), m.group(2)).size()
                                == (m.group(4) != null ? 2 : m.group(3) == null ? 1 : count(m.group(3))));
        shape(
                "(?:There is no running loan" + AT + "|" + O + " has no running loan" + AT
                        + ") now, so none is late\\.",
                m -> running(m.group(1) == null ? m.group(4) : m.group(1), m.group(3))
                        .isEmpty());
        shape(
                M + " has the most late money" + AT + ": " + U + "( on \\d+ loans)?, " + SHARE
                        + " of (?:all late money|the late money" + AT + ")\\.",
                m -> (m.group(2) == null && m.group(3) == null) == m.group().contains("all late money")
                        && most(
                                m.group(1),
                                m.group(4),
                                m.group(5),
                                m.group(6),
                                by(lateOnes(m.group(2), m.group(3)), AskLookupsTest::late),
                                lateOnes(m.group(2), m.group(3))));
        shape(
                M + " owes you the most" + AT + ": " + U + "( on \\d+ loans)?, " + SHARE + " of everything owed" + AT
                        + "\\.",
                m -> most(
                        m.group(1),
                        m.group(4),
                        m.group(5),
                        m.group(6),
                        by(running(m.group(2), m.group(3)), AskLookupsTest::owed),
                        running(m.group(2), m.group(3))));
        shape("Only " + M + " (has late money|owes you)" + AT + ": " + U + "\\.", m -> {
            boolean lateOnly = m.group(2).startsWith("has");
            Map<UUID, Long> of = lateOnly
                    ? by(lateOnes(m.group(3), m.group(4)), AskLookupsTest::late)
                    : by(running(m.group(3), m.group(4)), AskLookupsTest::owed);
            return of.size() == 1 && eq(of.get(UUID.fromString(m.group(1))), money(m.group(5)));
        });
        shape("(\\{M:.*\\}) (have the most late money|owe you the most)" + AT + ", " + U + " each\\.", m -> {
            Map<UUID, Long> of = m.group(2).startsWith("have")
                    ? by(lateOnes(m.group(3), m.group(4)), AskLookupsTest::late)
                    : by(running(m.group(3), m.group(4)), AskLookupsTest::owed);
            long top = of.values().stream().mapToLong(Long::longValue).max().orElseThrow();
            List<String> level = of.entrySet().stream()
                    .filter(e -> e.getValue() == top)
                    .map(e -> e.getKey().toString())
                    .sorted()
                    .toList();
            Matcher ids = java.util.regex.Pattern.compile(M).matcher(m.group(1));
            return top == money(m.group(5))
                    && ids.results().map(x -> x.group(1)).sorted().toList().equals(level);
        });
        shape("(\\d+) borrowers (have the most late money|owe you the most)" + AT + ", " + U + " each\\.", m -> {
            Map<UUID, Long> of = m.group(2).startsWith("have")
                    ? by(lateOnes(m.group(3), m.group(4)), AskLookupsTest::late)
                    : by(running(m.group(3), m.group(4)), AskLookupsTest::owed);
            return of.values().stream().filter(v -> v == money(m.group(5))).count() == count(m.group(1))
                    && of.values().stream().allMatch(v -> v <= money(m.group(5)));
        });
        shape(
                "Late money" + AT + " is " + U + " today, (?:the same as|" + U + " (more|less) than) on " + DAY + "\\.",
                m -> change(m.group(1), money(m.group(3)), m.group(4), m.group(5), m.group(6)));
        shape("(\\d+) loans?" + AT + " became late in the last 7 days, with " + U + " unpaid\\.", m -> {
            List<Loan> fresh = lateOnes(m.group(2), m.group(3)).stream()
                    .filter(l -> days(l) <= 7)
                    .toList();
            return fresh.size() == count(m.group(1)) && sum(fresh, AskLookupsTest::late) == money(m.group(4));
        });
        shape(
                "The longest any loan" + AT + " has been late is " + N + " days?\\.",
                m -> lateOnes(m.group(1), m.group(2)).stream()
                                .mapToInt(AskLookupsTest::days)
                                .max()
                                .orElseThrow()
                        == count(m.group(3)));
        shape(
                "You could say to " + M + ": \"Good day, \\{M:\\1\\}\\. (?:" + U
                        + " on your (loans?) is late, and the first of it was due on " + DAY
                        + "|You are late with a loan payment)\\. Which day this week can you pay, and how much\\?\"",
                m -> {
                    // It tells a borrower what they owe: all of it, of every officer and branch, or no sum at all.
                    List<Loan> theirs = lateOnes(null, null).stream()
                            .filter(l -> l.member().toString().equals(m.group(1)))
                            .toList();
                    if (m.group(2) == null) {
                        return !now[0].reach().everything() && !theirs.isEmpty();
                    }
                    return now[0].reach().everything()
                            && sum(theirs, AskLookupsTest::late) == money(m.group(2))
                            && m.group(3).equals(theirs.size() > 1 ? "loans" : "loan")
                            && ChronoUnit.DAYS.between(day(m.group(4)), TODAY)
                                    == theirs.stream()
                                            .mapToInt(AskLookupsTest::days)
                                            .max()
                                            .orElse(-1);
                });
        shape("(\\d+) borrowers?" + AT + " owes? you " + U + "(?: in all,)? on (\\d+) loans?\\.", m -> {
            List<Loan> all = running(m.group(2), m.group(3));
            return by(all, AskLookupsTest::owed).size() == count(m.group(1))
                    && all.size() == count(m.group(5))
                    && sum(all, AskLookupsTest::owed) == money(m.group(4));
        });
        shape(
                "Nobody" + AT + " owes you anything on a loan now\\.",
                m -> running(m.group(1), m.group(2)).isEmpty());
        shape(
                "There is no running loan" + AT + " now\\.",
                m -> running(m.group(1), m.group(2)).isEmpty());
        shape(
                "None of the " + U + " owed" + AT + " is late\\.",
                m -> lateOnes(m.group(2), m.group(3)).isEmpty()
                        && money(m.group(1)) == sum(running(m.group(2), m.group(3)), AskLookupsTest::owed));
        shape(
                U + " of the " + U + " owed" + AT + " is late\\.",
                m -> money(m.group(2)) == sum(running(m.group(3), m.group(4)), AskLookupsTest::owed)
                        && money(m.group(1)) == sum(running(m.group(3), m.group(4)), AskLookupsTest::late));
        shape("The 10 borrowers" + AT + " who owe the most hold " + SHARE + " of everything owed" + AT + "\\.", m -> {
            List<Long> v = by(running(m.group(1), m.group(2)), AskLookupsTest::owed).values().stream()
                    .sorted(Comparator.reverseOrder())
                    .toList();
            return v.size() > 10
                    && share(
                                    v.stream()
                                            .limit(10)
                                            .mapToLong(Long::longValue)
                                            .sum(),
                                    v.stream().mapToLong(Long::longValue).sum())
                            .equals(m.group(3));
        });
        // Falling due
        shape(
                U + " is (due|still to come) from borrowers" + AT + " " + WHEN + ", on (\\d+) loans?\\.(?: " + U
                        + " due then is already paid\\.)?",
                m -> {
                    LocalDate[] w = when(m.group(5));
                    List<Loan> in = running(m.group(3), m.group(4)).stream()
                            .filter(l -> due(l, w[0], w[1]) > 0)
                            .toList();
                    long paid = sum(part(m.group(3), m.group(4)), l -> settled(l, w));
                    return in.size() == count(m.group(6))
                            && sum(in, l -> due(l, w[0], w[1])) == money(m.group(1))
                            && (m.group(7) == null || paid == money(m.group(7)))
                            && m.group(2).equals("due") == (paid == 0);
                });
        shape("Nothing is due from borrowers" + AT + " " + WHEN + "\\.", m -> {
            LocalDate[] w = when(m.group(3));
            return sum(running(m.group(1), m.group(2)), l -> due(l, w[0], w[1])) == 0
                    && sum(part(m.group(1), m.group(2)), l -> settled(l, w)) == 0;
        });
        shape("Everything due" + AT + " " + WHEN + " is already paid: " + U + "\\.", m -> {
            LocalDate[] w = when(m.group(3));
            return sum(running(m.group(1), m.group(2)), l -> due(l, w[0], w[1])) == 0
                    && sum(part(m.group(1), m.group(2)), l -> settled(l, w)) == money(m.group(4));
        });
        shape(
                "After that, the next payment" + AT + " is due on [A-Z][a-z]+ " + DAY + "\\.",
                m -> sum(running(m.group(1), m.group(2)), l -> due(l, day(m.group(3)), day(m.group(3)))) > 0);
        shape(
                "The next payment" + AT + " is " + U + ", due (?:today, |on [A-Z][a-z]+ )" + DAY + ", from (.+)\\.",
                m -> {
                    LocalDate d = day(m.group(4));
                    List<Loan> on = running(m.group(1), m.group(2)).stream()
                            .filter(l -> due(l, d, d) > 0)
                            .toList();
                    boolean first = d.equals(TODAY)
                            || sum(running(m.group(1), m.group(2)), l -> due(l, TODAY, d.minusDays(1))) == 0;
                    long people = on.stream().map(Loan::member).distinct().count();
                    return first
                            && sum(on, l -> due(l, d, d)) == money(m.group(3))
                            && (m.group(5).endsWith("borrowers")
                                    ? m.group(5).equals(people + " borrowers")
                                    : on.stream()
                                                    .allMatch(l -> m.group(5)
                                                            .contains(l.member().toString()))
                                            && people <= 2);
                });
        shape("The biggest day" + AT + " " + WHEN + " is ([A-Z][a-z]+) " + DAY + ", with " + U + " to come\\.", m -> {
            LocalDate[] w = when(m.group(3));
            LocalDate d = day(m.group(5));
            List<Loan> all = running(m.group(1), m.group(2));
            long top = money(m.group(6));
            return d.getDayOfWeek().name().equalsIgnoreCase(m.group(4))
                    && sum(all, l -> due(l, d, d)) == top
                    && w[0].datesUntil(w[1].plusDays(1))
                            .filter(x -> !x.equals(d))
                            .allMatch(x -> sum(all, l -> due(l, x, x)) < top);
        });
        shape(
                "(?:Every loan|(\\d+) of the (\\d+) loans?) with money due" + AT + " " + WHEN
                        + " (?:is|are) late already\\.",
                m -> {
                    LocalDate[] w = when(m.group(5));
                    List<Loan> in = running(m.group(3), m.group(4)).stream()
                            .filter(l -> due(l, w[0], w[1]) > 0)
                            .toList();
                    long late = in.stream().filter(l -> late(l) > 0).count();
                    return m.group(2) == null
                            ? late == in.size()
                            : late == count(m.group(1)) && in.size() == count(m.group(2));
                });
        shape(
                U + AT + " is already late from earlier days, on (\\d+) loans?\\.",
                m -> lateOnes(m.group(2), m.group(3)).size() == count(m.group(4))
                        && sum(lateOnes(m.group(2), m.group(3)), AskLookupsTest::late) == money(m.group(1)));
        shape("With the late money, there is " + U + " to collect" + AT + " " + WHEN + "\\.", m -> {
            LocalDate[] w = when(m.group(4));
            return sum(running(m.group(2), m.group(3)), l -> due(l, w[0], w[1]) + late(l)) == money(m.group(1));
        });
        // In and out
        shape(
                "(?:No payment from borrowers" + AT + " is recorded|Borrowers" + AT + " paid you " + U + ") "
                        + NOT_SHORT
                        + WHEN
                        + "(?:, on (\\d+) loans?)?\\.((?: That is| There was| It was| It is too early).*)?",
                m -> {
                    String b = m.group(1) == null ? m.group(3) : m.group(1);
                    String o = m.group(2) == null ? m.group(4) : m.group(2);
                    LocalDate[] w = when(m.group(6));
                    List<Loan> of = part(b, o);
                    long is = sum(of, l -> paid(l, w[0], w[1]));
                    return is == (m.group(5) == null ? 0 : money(m.group(5)))
                            && (m.group(7) == null
                                    || of.stream()
                                                    .filter(l -> paid(l, w[0], w[1]) > 0)
                                                    .count()
                                            == count(m.group(7)))
                            && against(
                                    m.group(8) == null ? "" : m.group(8),
                                    is,
                                    w,
                                    d -> sum(of, l -> paid(l, d[0], d[1])));
                });
        shape(
                "(?:No loan" + AT + " was given out|You lent out " + U + AT + ") " + NOT_SHORT + WHEN
                        + "(?:, in (\\d+) loans?)?\\.((?: That is| There was| It was).*)?",
                m -> {
                    LocalDate[] w = when(m.group(6));
                    List<Loan> of = m.group(3) == null ? part(m.group(1), m.group(2)) : part(m.group(4), m.group(5));
                    long is = sum(of, l -> lent(l, w));
                    return is == (m.group(3) == null ? 0 : money(m.group(3)))
                            && (m.group(7) == null
                                    || of.stream().filter(l -> lent(l, w) > 0).count() == count(m.group(7)))
                            && against(m.group(8) == null ? "" : m.group(8), is, w, d -> sum(of, l -> lent(l, d)));
                });
        // The same of this month in one short sentence, for a general question
        shape(
                "(?:No payment from borrowers" + AT + " is recorded|Borrowers" + AT + " paid you " + U + ")" + SO_FAR,
                m -> soFar(
                        m,
                        5,
                        m.group(5) == null ? 0 : money(m.group(5)),
                        d -> sum(
                                part(
                                        m.group(1) == null ? m.group(3) : m.group(1),
                                        m.group(2) == null ? m.group(4) : m.group(2)),
                                l -> paid(l, d[0], d[1]))));
        shape("(?:No loan" + AT + " was given out|You lent out " + U + AT + ")" + SO_FAR, m -> {
            List<Loan> of = m.group(3) == null ? part(m.group(1), m.group(2)) : part(m.group(4), m.group(5));
            return soFar(m, 5, m.group(3) == null ? 0 : money(m.group(3)), d -> sum(of, l -> lent(l, d)));
        });
        shape(
                "You made (a loss of )?" + U + "( after expenses)?" + AT
                        + " this month so far(?:, with no expenses recorded)?(?:, against (a loss of )?"
                        + U + " from (.+))?\\.",
                m -> {
                    LocalDate[] w = {TODAY.withDayOfMonth(1), TODAY};
                    LocalDate[] b = AskLookups.before(w[0], w[1]);
                    boolean held = now[0].completeSince != null && !now[0].completeSince.isAfter(b[0]);
                    return net(figures(m.group(4), w)) == signed(m.group(1), m.group(2))
                            && costs(m.group(4))
                            && (figures(m.group(4), w).expensesMinor() == 0) == (m.group(3) == null)
                            && m.group().contains("with no expenses recorded") == (m.group(3) == null)
                            && held == (m.group(7) != null)
                            && (!held
                                    || eq(List.of(when(m.group(8))), List.of(b))
                                            && net(figures(m.group(4), b)) == signed(m.group(6), m.group(7)));
                });
        shape("The average loan given out" + AT + " " + WHEN + " was " + U + "\\.", m -> {
            LocalDate[] w = when(m.group(3));
            List<Loan> of = part(m.group(1), m.group(2)).stream()
                    .filter(l -> lent(l, w) > 0)
                    .toList();
            return Math.round((double) sum(of, l -> lent(l, w)) / of.size()) == money(m.group(4));
        });
        shape(
                "A fair comparison with (.+) is not possible yet: your full records start only on " + DAY + "\\.",
                m -> now[0].completeSince.isAfter(when(m.group(1))[0]) && now[0].completeSince.equals(day(m.group(2))));
        shape(
                "(?:Every loan" + AT
                        + " that still owes money (?:from|due on) (.+) had at least one payment (?:in those days|on that day)|Nothing that fell due (?:from|on) (.+?) is still unpaid"
                        + AT + ")\\.",
                m -> {
                    boolean every = m.group(3) != null;
                    LocalDate[] w = when(every ? m.group(3) : m.group(4));
                    List<Loan> owing =
                            running(every ? m.group(1) : m.group(5), every ? m.group(2) : m.group(6)).stream()
                                    .filter(l -> due(l, w[0], w[1]) > 0)
                                    .toList();
                    return every
                            ? !owing.isEmpty() && owing.stream().allMatch(l -> paid(l, w[0], w[1]) > 0)
                            : owing.isEmpty();
                });
        // Paid off
        shape(
                "(?:No loan|(\\d+) loans?)" + AT + " (?:was|were) paid off " + WHEN + "\\.",
                m -> off(m.group(2), when(m.group(4))).size() == (m.group(1) == null ? 0 : count(m.group(1))));
        shape(
                "Every borrower" + AT + " who paid off a loan " + WHEN + " has another running now\\.",
                m -> off(m.group(1), when(m.group(3))).stream()
                        // "Another" may be one this person cannot see: it is said of the whole business.
                        .allMatch(l -> now[0].loans.stream()
                                .anyMatch(r -> r.member().equals(l.member()) && r.runningOn(TODAY))));
        // One person
        shape(M + " has no running loan now\\.", m -> mine(m.group(1)).isEmpty());
        shape(
                M + " owes you " + U + "(?: on (\\d+) loans)?(?: and is not late|\\. " + U
                        + " of it is late, (the) oldest by (\\d+) days?|, (all) of it late, (the) oldest by (\\d+) days?)\\.",
                m -> {
                    List<Loan> l = mine(m.group(1));
                    return sum(l, AskLookupsTest::owed) == money(m.group(2))
                            && l.size() == (m.group(3) == null ? 1 : count(m.group(3)))
                            && sum(l, AskLookupsTest::late)
                                    == (m.group(7) != null
                                            ? money(m.group(2))
                                            : m.group(4) == null ? 0 : money(m.group(4)))
                            && (m.group(6) == null && m.group(9) == null
                                    || l.stream()
                                                    .mapToInt(AskLookupsTest::days)
                                                    .max()
                                                    .orElse(0)
                                            == count(m.group(6) == null ? m.group(9) : m.group(6)));
                });
        shape(
                M + " got a loan of " + U + ", given on " + DAY + "\\. The last instalment (is|was) due on " + DAY
                        + "\\.",
                m -> mine(m.group(1)).stream()
                        .anyMatch(l -> l.lent().principal() == money(m.group(2))
                                && l.lent().on().equals(day(m.group(3)))
                                && lastUnpaid(l).equals(day(m.group(5)))
                                && m.group(4).equals(lastUnpaid(l).isBefore(TODAY) ? "was" : "is")));
        shape(
                M + "'s next instalments? (is|are) " + U + "(?: on the loan of " + U
                        + "| on (\\d+) loans)?, due (?:(today)|on " + DAY + ")\\.",
                m -> {
                    LocalDate d = m.group(6) != null ? TODAY : day(m.group(7));
                    List<Loan> all = mine(m.group(1));
                    List<Loan> on = all.stream().filter(l -> due(l, d, d) > 0).toList();
                    return sum(on, l -> due(l, d, d)) == money(m.group(3))
                            && m.group(2).equals(on.size() == 1 ? "is" : "are")
                            && (m.group(4) != null || m.group(5) != null) == all.size() > 1
                            && (m.group(4) == null
                                    || on.size() == 1 && on.getFirst().lent().principal() == money(m.group(4)))
                            && (m.group(5) == null || on.size() == count(m.group(5)))
                            && (d.equals(TODAY) || sum(all, l -> due(l, TODAY, d.minusDays(1))) == 0);
                });
        // What was paid: on the loan that runs, or on others that are named as such.
        shape(
                "No loan payment from " + M + " is recorded yet\\.",
                m -> mine(m.group(1)).isEmpty()
                        && everOf(m.group(1)).stream()
                                .allMatch(l -> l.lent().paid().isEmpty()));
        shape("No payment is recorded yet on the loan " + M + " has now\\.", m -> {
            List<Loan> l = mine(m.group(1));
            return l.size() == 1 && l.getFirst().lent().paid().isEmpty();
        });
        shape(
                M + " has paid " + U + " on the loan they have now(?:, the last payment " + U + ")?,? on " + DAY
                        + "\\.",
                m -> {
                    List<Loan> l = mine(m.group(1));
                    return l.size() == 1 && paidOn(l, m.group(2), m.group(3), m.group(4));
                });
        shape(
                M + "'s (other loans?, now closed|loans? that (?:was|were) written off): " + U
                        + " paid, the last payment on " + DAY + "\\.",
                m -> {
                    boolean lost = m.group(2).contains("written");
                    List<Loan> l = everOf(m.group(1)).stream()
                            .filter(x -> lost ? x.writtenOffOn() != null : x.writtenOffOn() == null && owed(x) == 0)
                            .toList();
                    return m.group(2).matches(l.size() == 1 ? ".*loan\\b.*" : ".*loans\\b.*")
                            && sum(l, x -> x.paidBy(TODAY)) == money(m.group(3))
                            && lastOf(l).equals(day(m.group(4)));
                });
        shape(
                M
                        + " (?:has not fully paid (?:any of )?the (\\d+) instalments? that fell due|paid (\\d+) instalments? on time and (none|\\d+) late) on (the loans? they have now|other loans)(?:, and (\\d+) that fell due (?:is|are) not fully paid)?, going by BMS\\.",
                m -> {
                    List<Loan> runs = mine(m.group(1));
                    List<Loan> of = m.group(5).startsWith("the")
                            ? runs
                            : everOf(m.group(1)).stream()
                                    .filter(l -> !runs.contains(l))
                                    .toList();
                    int[] h = habit(of);
                    return m.group(5).startsWith("the loans") == (runs.size() > 1 && of == runs)
                            && (m.group(2) != null
                                    ? h[0] + h[1] == 0 && h[2] == count(m.group(2))
                                    : h[0] == count(m.group(3))
                                            && h[1] == number(m.group(4))
                                            && h[2] == (m.group(6) == null ? 0 : count(m.group(6))));
                });
        shape(
                "(?:BMS has no loan that " + M + " paid off(?:; your full records start only on .+)?|" + M
                        + " has paid off (\\d+) loans? in BMS, " + U + " lent in all)\\.",
                m -> {
                    List<Loan> done = everOf(m.group(1) == null ? m.group(2) : m.group(1)).stream()
                            .filter(l -> l.writtenOffOn() == null && owed(l) == 0)
                            .toList();
                    return done.size() == (m.group(3) == null ? 0 : count(m.group(3)))
                            && (m.group(4) == null || sum(done, l -> l.lent().principal()) == money(m.group(4)));
                });
        shape(
                "(\\d+) loans? of " + M + " (?:was|were) written off\\.",
                m -> everOf(m.group(2)).stream()
                                .filter(l -> l.writtenOffOn() != null)
                                .count()
                        == count(m.group(1)));
        shape(
                M + " promised " + U + "(?: by " + DAY
                        + "| for (today))(, and the promise is still open)?\\.?(?: It is for the loan of " + U
                        + "\\.)?",
                m -> now[0].promised.stream()
                        .anyMatch(p -> p.memberId().toString().equals(m.group(1))
                                && (m.group(6) == null
                                        || mine(m.group(1)).stream()
                                                .anyMatch(l -> l.id().equals(p.loanId())
                                                        && l.lent().principal() == money(m.group(6))))
                                && p.minor() == money(m.group(2))
                                && p.on().equals(m.group(4) != null ? TODAY : day(m.group(3)))
                                && (m.group(5) != null) == p.on().isBefore(TODAY)));
        shape(
                "No open promise to pay" + AT + " is recorded\\.",
                m -> open(m.group(1), m.group(2)).isEmpty());
        shape("(\\d+) promises? to pay" + AT + " (?:is|are) still open, " + U + " in all: (.+)\\.", m -> {
            var open = open(m.group(2), m.group(3));
            Map<String, Integer> parts = new LinkedHashMap<>();
            java.util.regex.Pattern.compile("(\\d+) (?:is|are) (past the day|for today|for later)")
                    .matcher(m.group(5))
                    .results()
                    .forEach(x -> parts.put(x.group(2), count(x.group(1))));
            return open.size() == count(m.group(1))
                    && open.stream().mapToLong(p -> p.minor()).sum() == money(m.group(4))
                    && parts.getOrDefault("past the day", 0)
                            == open.stream().filter(p -> p.on().isBefore(TODAY)).count()
                    && parts.getOrDefault("for today", 0)
                            == open.stream().filter(p -> p.on().equals(TODAY)).count()
                    && parts.getOrDefault("for later", 0)
                            == open.stream().filter(p -> p.on().isAfter(TODAY)).count();
        });
        shape(
                "(?:No promise to pay" + AT + " was marked kept or broken|Of the (\\d+) promises?" + AT + " settled) "
                        + WHEN + "(?:, (\\d+) (?:was|were) kept and (\\d+) (?:was|were) broken)?\\.",
                m -> {
                    LocalDate[] w = when(m.group(6));
                    var in = now[0].settledPromises
                            .subMap(w[0], true, w[1], true)
                            .values();
                    long kept = in.stream().filter(k -> k).count();
                    return in.size() == (m.group(3) == null ? 0 : count(m.group(3)))
                            && (m.group(3) == null
                                    || kept == count(m.group(7)) && in.size() - kept == count(m.group(8)));
                });
        // Officers and branches
        String side = AT + ": (\\d+) running loans?, " + U + " owed, (?:none of it late|" + U + " of it late \\("
                + SHARE + "\\) on (\\d+) loans?)(?:\\. Paid in this month: " + U + ")?\\.?";
        shape("\\{([OB]):([0-9a-f-]{36})\\}" + side, m -> {
            boolean officer = m.group(1).equals("O");
            // A row under "Each loan officer at a branch" leaves out the branch its heading named.
            String branch = officer ? m.group(3) != null ? m.group(3) : heading : m.group(2);
            List<Loan> of = running(branch, officer ? m.group(2) : null);
            LocalDate first = TODAY.withDayOfMonth(1);
            return of.size() == count(m.group(5))
                    && sum(of, AskLookupsTest::owed) == money(m.group(6))
                    && sum(of, AskLookupsTest::late) == (m.group(7) == null ? 0 : money(m.group(7)))
                    && (m.group(8) == null
                            || share(sum(of, AskLookupsTest::late), sum(of, AskLookupsTest::owed))
                                            .equals(m.group(8))
                                    && of.stream().filter(l -> late(l) > 0).count() == count(m.group(9)))
                    && (m.group(10) == null
                            || sum(part(branch, officer ? m.group(2) : null), l -> paid(l, first, TODAY))
                                    == money(m.group(10)));
        });
        String fairly = " This compares the (\\d+) (loan officers|branches) with 5 or more running loans" + AT + "\\.";
        shape(
                "\\{[OB]:([0-9a-f-]{36})\\} has the (smallest|largest) share late: (?:none of the " + U + " owed|"
                        + SHARE + ", or " + U + " of the " + U + " owed)\\." + fairly,
                m -> {
                    Map<UUID, List<Loan>> fair = fair(m.group(8).equals("branches"), m.group(9));
                    List<Loan> its = fair.get(UUID.fromString(m.group(1)));
                    double part = part(its);
                    boolean best = m.group(2).equals("smallest");
                    return fair.size() == count(m.group(7))
                            && fair.entrySet().stream()
                                    .filter(e -> !e.getKey().toString().equals(m.group(1)))
                                    .allMatch(e -> best ? part(e.getValue()) > part : part(e.getValue()) < part)
                            && (m.group(3) != null
                                    ? sum(its, AskLookupsTest::late) == 0
                                            && sum(its, AskLookupsTest::owed) == money(m.group(3))
                                    : sum(its, AskLookupsTest::late) == money(m.group(5))
                                            && sum(its, AskLookupsTest::owed) == money(m.group(6))
                                            && share(money(m.group(5)), money(m.group(6)))
                                                    .equals(m.group(4)));
                });
        shape(
                "(?:All have the same share of their money late, (.+?)|(.+) are level with the (smallest|largest) share late, (.+?))\\."
                        + fairly,
                m -> {
                    Map<UUID, List<Loan>> fair = fair(m.group(6).equals("branches"), m.group(7));
                    var parts = fair.values().stream().mapToDouble(AskLookupsTest::part);
                    double edge = "largest".equals(m.group(3))
                            ? parts.max().orElseThrow()
                            : parts.min().orElseThrow();
                    List<List<Loan>> level = fair.entrySet().stream()
                            .filter(e -> part(e.getValue()) == edge
                                    && (m.group(2) == null
                                            || m.group(2).contains(e.getKey().toString())))
                            .map(Map.Entry::getValue)
                            .toList();
                    String share = m.group(1) == null ? m.group(4) : m.group(1);
                    return fair.size() == count(m.group(5))
                            && level.size()
                                    == fair.values().stream()
                                            .filter(v -> part(v) == edge)
                                            .count()
                            && (m.group(2) != null || level.size() == fair.size())
                            && share.equals(
                                    edge == 0
                                            ? "0%"
                                            : share(
                                                    sum(level.getFirst(), AskLookupsTest::late),
                                                    sum(level.getFirst(), AskLookupsTest::owed)));
                });
        shape("Borrowers of " + O + " paid the most this month so far, " + U + "\\." + fairly, m -> {
            Map<UUID, List<Loan>> fair = fair(false, m.group(5));
            LocalDate first = TODAY.withDayOfMonth(1);
            ToLongFunction<String> took = o -> sum(part(m.group(5), o), l -> paid(l, first, TODAY));
            return fair.size() == count(m.group(3))
                    && took.applyAsLong(m.group(1)) == money(m.group(2))
                    && fair.keySet().stream()
                            .filter(o -> !o.toString().equals(m.group(1)))
                            .allMatch(o -> took.applyAsLong(o.toString()) < money(m.group(2)));
        });
        shape(
                "Officers" + AT + " cannot be compared fairly yet: (none has|only one has) 5 or more running loans\\.",
                m -> fair(false, m.group(1)).size() == (m.group(3).startsWith("none") ? 0 : 1));
        shape(
                "(\\d+) officers?" + AT + " (?:has|have) fewer than 5 running loans, too few to compare fairly\\.",
                m -> running(m.group(2), null).stream()
                                        .map(Loan::officer)
                                        .distinct()
                                        .count()
                                - fair(false, m.group(2)).size()
                        == count(m.group(1)));
        shape(
                "Officers have different borrowers, so ask before you judge: late loans do not prove poor work\\.",
                m -> true);
        shape(
                O + " has no running loan" + AT + " now\\.",
                m -> running(m.group(2), m.group(1)).isEmpty());
        shape(
                O + " has fewer than 5 running loans" + AT + ", too few to compare fairly\\.",
                m -> running(m.group(2), m.group(1)).size() < 5);
        shape(
                O
                        + " (?:has the|is level with the) smallest share late of the (\\d+) officers with 5 or more running loans"
                        + AT + "\\.",
                m -> {
                    Map<UUID, List<Loan>> fair = fair(false, m.group(3));
                    double part = part(fair.get(UUID.fromString(m.group(1))));
                    long level =
                            fair.values().stream().filter(v -> part(v) == part).count();
                    return fair.size() == count(m.group(2))
                            && fair.values().stream().allMatch(v -> part(v) >= part)
                            && (level > 1) == m.group().contains("is level");
                });
        shape(
                "(\\d+) of the other (\\d+) officers with 5 or more running loans" + AT
                        + " (?:has|have) a smaller share late than " + O + "\\.",
                m -> {
                    Map<UUID, List<Loan>> fair = fair(false, m.group(3));
                    double part = part(fair.get(UUID.fromString(m.group(5))));
                    return fair.size() - 1 == count(m.group(2))
                            && fair.values().stream()
                                            .filter(v -> part(v) < part)
                                            .count()
                                    == count(m.group(1));
                });
        shape(
                "Borrowers of " + O + AT + " paid " + U + " " + WHEN + ", (?:the same as|" + U
                        + " (more|less) than the " + U + ") from (.+)\\.",
                m -> {
                    LocalDate[] w = when(m.group(5));
                    LocalDate[] b = when(m.group(9));
                    List<Loan> of = part(m.group(2), m.group(1));
                    long is = sum(of, l -> paid(l, w[0], w[1]));
                    long was = sum(of, l -> paid(l, b[0], b[1]));
                    return is == money(m.group(4))
                            && eq(List.of(b), List.of(AskLookups.before(w[0], w[1])))
                            && (m.group(6) == null
                                    ? is == was
                                    : money(m.group(8)) == was
                                            && Math.abs(is - was) == money(m.group(6))
                                            && m.group(7).equals(is > was ? "more" : "less"));
                });
        shape(
                "You (have|can see) only one (?:open )?branch, so there is nothing to compare\\.",
                m -> m.group(1).equals("have")
                        ? now[0].places.size() == 1
                        : now[0].reach().branches().size() == 1);
        shape(B + " is owed the most of your branches: " + U + " on (\\d+) loans?\\.", m -> {
            List<Loan> its = running(m.group(1), null);
            return sum(its, AskLookupsTest::owed) == money(m.group(2))
                    && its.size() == count(m.group(3))
                    && now[0].places.stream()
                            .filter(p -> place.test(p) && !p.toString().equals(m.group(1)))
                            .allMatch(p -> sum(running(p.toString(), null), AskLookupsTest::owed) < money(m.group(2)));
        });
        shape(
                "(\\d+) open branch(?:es have| has) no running loan\\.",
                m -> now[0].places.stream()
                                .filter(p -> place.test(p)
                                        && running(p.toString(), null).isEmpty())
                                .count()
                        == count(m.group(1)));
        // Ending, waiting, cash
        shape(
                "No running loan" + AT + " ends from today to " + DAY + "\\.",
                m -> ending(m.group(1), m.group(2), day(m.group(3))).isEmpty());
        shape(
                "(\\d+) running loans?" + AT + " ends? from today to " + DAY + ", with " + U + " still to pay\\.",
                m -> ending(m.group(2), m.group(3), day(m.group(4))).size() == count(m.group(1))
                        && sum(ending(m.group(2), m.group(3), day(m.group(4))), AskLookupsTest::owed)
                                == money(m.group(5)));
        shape("(\\d+) running loans?" + AT + " (?:is|are) past the last day and still owes? " + U + "\\.", m -> {
            List<Loan> over = running(m.group(2), m.group(3)).stream()
                    .filter(l -> lastUnpaid(l).isBefore(TODAY))
                    .toList();
            return over.size() == count(m.group(1)) && sum(over, AskLookupsTest::owed) == money(m.group(4));
        });
        shape(
                "No loan application" + AT + " is waiting now\\.",
                m -> asked(m.group(1)).isEmpty());
        shape("(\\d+) loan applications? (?:is|are) waiting" + AT + ", " + U + " in all\\.", m -> {
            var in = asked(m.group(2));
            return in.size() == count(m.group(1))
                    && in.stream().mapToLong(a -> a.minor()).sum() == money(m.group(4));
        });
        String unseen = "( Investors are not counted: you do not have access to them\\.)?";
        shape(
                "If everyone pays on the day, " + U + " comes in by " + DAY
                        + "\\. (?:You have promised out (.+)|No approved loan (?:or investor is waiting for money by then|is waiting to be paid out))\\."
                        + unseen,
                m -> in(m.group(2)) == money(m.group(1))
                        && (m.group(3) == null
                                ? out(m.group(2), m.group(4)) == 0
                                        && m.group().contains("or investor") == (m.group(4) == null)
                                : java.util.regex.Pattern.compile(U)
                                                .matcher(m.group(3))
                                                .results()
                                                .mapToLong(x -> money(x.group(1)))
                                                .sum()
                                        == out(m.group(2), m.group(4))));
        shape(
                "If everyone pays on the day, " + U + " is left by " + DAY + " after what you promised out\\." + unseen,
                m -> in(m.group(2)) - out(m.group(2), m.group(3)) == money(m.group(1)));
        shape(
                "Even if everyone pays on the day, you are " + U + " short of what you promised out by " + DAY + "\\."
                        + unseen,
                m -> out(m.group(2), m.group(3)) - in(m.group(2)) == money(m.group(1)));
        shape(
                "Yes, if everyone pays on the day: " + U + " would be left by " + DAY + " after you lend " + U
                        + " and pay what you promised out\\." + unseen,
                m -> in(m.group(2)) - out(m.group(2), m.group(4)) - money(m.group(3)) == money(m.group(1)));
        shape(
                "Not from what comes in by " + DAY + ": to lend " + U + " and pay what you promised out, you need " + U
                        + " in hand, even if everyone pays on the day\\." + unseen,
                m -> money(m.group(2)) + out(m.group(1), m.group(4)) - in(m.group(1)) == money(m.group(3)));
        shape(
                U + " on (\\d+) loans? is late already, so do not count on everyone paying on the day\\.",
                m -> lateOnes(null, null).size() == count(m.group(2))
                        && sum(lateOnes(null, null), AskLookupsTest::late) == money(m.group(1)));
        shape("This does not count the cash and bank money you hold now, which I cannot see\\.", m -> true);
        // Savings and investors
        shape("You hold " + U + " of members' savings\\.", m -> now[0].others.savingsMinor() == money(m.group(1)));
        shape(
                "Members saved " + U + " and withdrew " + U + " .+\\.",
                m -> now[0].others.savedMinor() == money(m.group(1))
                        && now[0].others.withdrawnMinor() == money(m.group(2)));
        shape(
                "You can see only (?:the loans you are the officer for, so (?:officers|branches) cannot be compared|your own loans, so savings and investments are not shown to you)\\.",
                m -> now[0].own != null);
        shape(
                "You do not have access to (savings|investments)\\. Ask your manager\\.",
                m -> m.group(1).equals("savings") ? !now[0].others.seesSavings() : !now[0].others.seesInvestments());
        shape(
                "There are no (savings accounts|investors' investments) in BMS for this business\\.",
                m -> m.group(1).startsWith("savings") ? !now[0].others.savings() : !now[0].others.investments());
        shape(
                "Investors have " + U + " with you, returns not counted\\.",
                m -> now[0].others.investedMinor() == money(m.group(1)));
        shape(
                "(?:No investment ends|(\\d+) investments? ends?) from today to 22 January(?:, with " + U
                        + " to pay back or renew)?\\.",
                m -> now[0].others.next30() == (m.group(1) == null ? 0 : count(m.group(1)))
                        && (m.group(2) == null || now[0].others.next30Minor() == money(m.group(2))));
        shape(
                "(\\d+) investments? (?:has|have) ended and (?:is|are) not paid back or renewed: " + U
                        + "(?:, the first)?,? since " + DAY + "\\.",
                m -> now[0].others.ended() == count(m.group(1))
                        && now[0].others.endedMinor() == money(m.group(2))
                        && now[0].others.endedFirst().equals(day(m.group(3))));
        // Income
        shape(
                "(You made a loss of|You made) " + U + "(?: after expenses)?" + AT + " " + WHEN + ": " + U
                        + " from interest, fees and penalties(?:, with no expenses recorded(?: there)?|, less "
                        + U
                        + " of expenses)(?: and less " + U + " of loans written off)?\\.",
                m -> {
                    LocalDate[] w = when(m.group(5));
                    Figures f = figures(m.group(3), w);
                    long lost = m.group(8) == null ? 0 : money(m.group(8));
                    long spent = m.group(7) == null ? 0 : money(m.group(7));
                    long gross = money(m.group(6));
                    long net = m.group(1).endsWith("loss of") ? -money(m.group(2)) : money(m.group(2));
                    return gross == f.interestMinor() + f.feesMinor()
                            && spent == f.expensesMinor()
                            && lost == f.writtenOffMinor()
                            && net == gross - spent - lost
                            && costs(m.group(3));
                });
        shape(
                "You made " + U + AT + " " + WHEN
                        + ", from interest, fees and penalties, with no expenses recorded(?: there)?\\.",
                m -> {
                    Figures f = figures(m.group(2), when(m.group(4)));
                    return f.interestMinor() + f.feesMinor() == money(m.group(1))
                            && f.expensesMinor() == 0
                            && f.writtenOffMinor() == 0
                            && costs(m.group(2));
                });
        shape("No income and no expense" + AT + " is recorded " + WHEN + "\\.", m -> {
            Figures f = figures(m.group(1), when(m.group(3)));
            return f.interestMinor() + f.feesMinor() == 0 && f.expensesMinor() == 0 && f.writtenOffMinor() == 0;
        });
        shape("Comparing (.+) with (.+?)" + AT + ": (.+)", m -> {
            LocalDate[] w = when(m.group(1));
            LocalDate[] b = when(m.group(2));
            // What follows is a sentence of ExplainMenu, which ExplainMenuTest reads back in every phrasing: here, that
            // its
            // amounts are of these two periods and of this branch, and that its direction is theirs.
            boolean spends = m.group(5).startsWith("net income") || m.group(5).startsWith("expenses");
            return eq(List.of(b), List.of(AskLookups.before(w[0], w[1])))
                    && (spends ? costs(m.group(3)) : !leftOut)
                    && explained(m.group(5), figures(m.group(3), w), figures(m.group(3), b));
        });
        shape(
                "No expense" + AT + " is recorded " + WHEN + ", so if you spent any, you made less than this shows\\.",
                m -> figures(m.group(1), when(m.group(3))).expensesMinor() == 0);
        shape(
                "Of the (\\d+) full months from ([A-Z][a-z]+ \\d{4}) to ([A-Z][a-z]+ \\d{4}), (.+?)" + AT
                        + " was (?:(highest|lowest) in (.+), |the same in each, )(a loss of )?" + U + "\\.",
                m -> {
                    List<LocalDate> months = months(m.group(2), m.group(3));
                    Map<LocalDate, Long> of =
                            months.stream().collect(Collectors.toMap(d -> d, d -> measure(m.group(4), m.group(5), d)));
                    long v = (m.group(9) == null ? 1 : -1) * money(m.group(10));
                    long edge = "lowest".equals(m.group(7))
                            ? of.values().stream()
                                    .mapToLong(Long::longValue)
                                    .min()
                                    .orElseThrow()
                            : of.values().stream()
                                    .mapToLong(Long::longValue)
                                    .max()
                                    .orElseThrow();
                    List<String> which = months.stream()
                            .filter(d -> of.get(d) == edge)
                            .map(AskWhen::month)
                            .toList();
                    return months.size() == count(m.group(1))
                            && (m.group(4).matches("net income|expenses") ? costs(m.group(5)) : !leftOut)
                            && v == edge
                            && (m.group(7) == null
                                    ? of.values().stream().distinct().count() == 1
                                    : which.stream().allMatch(m.group(8)::contains)
                                            && m.group(8).split(", | and ").length == which.size());
                });
        shape(
                "(.+?)" + AT + " over the last three full months, (.+) to (.+), was (a loss of )?" + U
                        + " in all, (?:the same as|" + U
                        + " (more|less) than) in the three months before(?: \\((a loss of )?" + U + "\\))?\\.",
                m -> {
                    List<LocalDate> months = months(m.group(4), m.group(5));
                    long is = months.stream()
                            .mapToLong(d -> measure(m.group(1), m.group(2), d))
                            .sum();
                    long was = months.stream()
                            .mapToLong(d -> measure(m.group(1), m.group(2), d.minusMonths(3)))
                            .sum();
                    return months.size() == 3
                            && (m.group(1).matches("Net income|Expenses") ? costs(m.group(2)) : !leftOut)
                            && months.getLast().equals(TODAY.withDayOfMonth(1).minusMonths(1))
                            && is == (m.group(6) == null ? 1 : -1) * money(m.group(7))
                            && (m.group(8) == null
                                    ? is == was
                                    : Math.abs(is - was) == money(m.group(8))
                                            && m.group(9).equals(is > was ? "more" : "less")
                                            && was == (m.group(10) == null ? 1 : -1) * money(m.group(11)));
                });
        shape(
                "There are not enough full months to compare yet: your full records start only on " + DAY + "\\.",
                m -> now[0].completeSince.equals(day(m.group(1))));
        shape(
                "Loans to watch shows nothing unusual today\\.",
                m -> now[0].forCaller(6).isEmpty());
        shape(
                M + " is (\\d+) days? late on \\{L:([0-9a-f-]{36})\\}\\.",
                m -> now[0].loans.stream()
                        .anyMatch(l -> l.id().toString().equals(m.group(3))
                                && days(l) == count(m.group(2))
                                && l.member().toString().equals(m.group(1))));
    }

    /** What the short sentences of this month leave to their longer forms. */
    private static final String NOT_SHORT = "(?!.*this month so far(?:\\.$|, (?:the same|after|against|UGX)))";

    private static final String SO_FAR = " this month so far(?:, (?:(the same as)|after (nothing)|after " + U + "|" + U
            + " (more|less) than) from (.+))?\\.";

    /** @param g the last group before {@link #SO_FAR} */
    private boolean soFar(Matcher m, int g, long is, ToLongFunction<LocalDate[]> of) {
        LocalDate[] w = {TODAY.withDayOfMonth(1), TODAY};
        LocalDate[] b = AskLookups.before(w[0], w[1]);
        boolean held = now[0].completeSince != null && !now[0].completeSince.isAfter(b[0]);
        if (is != of.applyAsLong(w) || held != (m.group(g + 6) != null)) {
            return false;
        }
        if (!held) {
            return true;
        }
        long was = of.applyAsLong(b);
        return eq(List.of(when(m.group(g + 6))), List.of(b))
                && (m.group(g + 1) != null
                        ? is == was
                        : m.group(g + 2) != null
                                ? was == 0 && is > 0
                                : m.group(g + 3) != null
                                        ? is == 0 && was == money(m.group(g + 3))
                                        : Math.abs(is - was) == money(m.group(g + 4))
                                                && m.group(g + 5).equals(is > was ? "more" : "less"));
    }

    private static long signed(String loss, String amount) {
        return (loss == null ? 1 : -1) * money(amount);
    }

    private static long net(Figures f) {
        return f.interestMinor() + f.feesMinor() - f.expensesMinor() - f.writtenOffMinor();
    }

    private static final java.util.regex.Pattern PAIR = java.util.regex.Pattern.compile(
            "^(Earned|Spent|Loans written off|Left over): (a loss of )?" + U + ", against (a loss of )?" + U + "$");

    /** The table on the screen holds the same amounts as the rows in words, and names each side once. */
    private static void table(Line l) {
        AskFound.Table t = l.table();
        assertThat(t).as(l.text()).isNotNull();
        String[] sides = l.bare().replaceAll(" at \\{B:.*", "").replace(":", "").split(", against ");
        assertThat(t.heads()).containsExactly(AskLookups.head(sides[0]), AskLookups.head(sides[1]));
        assertThat(t.title()).doesNotContain(sides[0]);
        Map<String, String> names = Map.of("Loans written off", "Written off");
        for (int i = 0; i < t.rows().size(); i++) {
            Matcher m = PAIR.matcher(l.rows().get(i).text());
            assertThat(m.matches()).isTrue();
            assertThat(t.rows().get(i).label()).isEqualTo(names.getOrDefault(m.group(1), m.group(1)));
            assertThat(t.rows().get(i).amounts())
                    .containsExactly(
                            (m.group(2) == null ? "" : "-") + m.group(3), (m.group(4) == null ? "" : "-") + m.group(5));
        }
        assertThat(l.rows().stream().skip(t.rows().size()).map(Row::text)).allMatch(r -> r.startsWith("Main reason: "));
    }

    /** Two periods side by side: each row is the same figure of both, and nothing that moved the result is missing. */
    private void sideBySide(String heading, List<Row> rows) {
        Matcher h = java.util.regex.Pattern.compile("^(.+), against (.+?)" + AT + ":$")
                .matcher(heading);
        assertThat(h.matches()).as(heading).isTrue();
        LocalDate[] w = when(h.group(1));
        LocalDate[] b = when(h.group(2));
        assertThat(b).as(heading).containsExactly(AskLookups.before(w[0], w[1]));
        assertThat(costs(h.group(3))).as(heading).isTrue();
        Figures now = figures(h.group(3), w);
        Figures was = figures(h.group(3), b);
        assertThat(rows.stream().map(r -> r.text().replaceAll(":.*", "")).filter(t -> !t.equals("Main reason")))
                .containsExactlyElementsOf(
                        now.writtenOffMinor() + was.writtenOffMinor() == 0
                                ? List.of("Earned", "Spent", "Left over")
                                : List.of("Earned", "Spent", "Loans written off", "Left over"));
        for (Row r : rows) {
            Matcher m = PAIR.matcher(r.text());
            if (!m.matches()) {
                assertThat(r.text()).startsWith("Main reason: ");
                assertThat(explained(r.text(), now, was)).as(r.text()).isTrue();
                continue;
            }
            ToLongFunction<Figures> of = switch (m.group(1)) {
                case "Earned" -> f -> f.interestMinor() + f.feesMinor();
                case "Spent" -> Figures::expensesMinor;
                case "Loans written off" -> Figures::writtenOffMinor;
                default -> AskLookupsTest::net;
            };
            assertThat(signed(m.group(2), m.group(3))).as(r.text()).isEqualTo(of.applyAsLong(now));
            assertThat(signed(m.group(4), m.group(5))).as(r.text()).isEqualTo(of.applyAsLong(was));
        }
    }

    // ---- Sums of the reader's own -----------------------------------------------------------------------------------

    private boolean anyPart(List<Loan> loans, Predicate<List<Loan>> holds) {
        return holds.test(loans)
                || now[0].places.stream()
                        .anyMatch(p -> holds.test(
                                loans.stream().filter(l -> l.branch().equals(p)).toList()))
                || now[0].officers.stream()
                        .anyMatch(o -> holds.test(loans.stream()
                                .filter(l -> l.officer().equals(o))
                                .toList()));
    }

    private boolean change(String branch, long is, String by, String way, String then) {
        LocalDate d = day(then);
        long was = world.stream()
                .filter(l -> branch == null || l.branch().toString().equals(branch))
                .filter(l -> !l.lent().on().isAfter(d)
                        && (l.writtenOffOn() == null || l.writtenOffOn().isAfter(d)))
                .mapToLong(l -> l.lent().unpaid(d).stream()
                        .filter(u -> u.due().isBefore(d))
                        .mapToLong(Unpaid::minor)
                        .sum())
                .sum();
        return is == sum(lateOnes(branch, null), AskLookupsTest::late)
                && (by == null ? is == was : Math.abs(is - was) == money(by) && way.equals(is > was ? "more" : "less"));
    }

    /** Loans of a branch and an officer, running or not. */
    private List<Loan> part(String branch, String officer) {
        return world.stream()
                .filter(l -> branch == null || l.branch().toString().equals(branch))
                .filter(l -> officer == null || l.officer().toString().equals(officer))
                .toList();
    }

    private static long lent(Loan l, LocalDate[] w) {
        return l.lent().on().isBefore(w[0]) || l.lent().on().isAfter(w[1])
                ? 0
                : l.lent().principal();
    }

    private List<Loan> off(String branch, LocalDate[] w) {
        return part(branch, null).stream()
                .filter(l -> l.writtenOffOn() == null && owed(l) == 0)
                .filter(l -> {
                    LocalDate last = l.lent().paid().stream()
                            .map(MadeUpBook.Paid::on)
                            .max(Comparator.naturalOrder())
                            .orElseThrow();
                    return !last.isBefore(w[0]) && !last.isAfter(w[1]);
                })
                .toList();
    }

    private List<Loan> mine(String member) {
        return running(null, null).stream()
                .filter(l -> l.member().toString().equals(member))
                .toList();
    }

    /** Those of one member that are in BMS: what is told of a person's past is told as that. */
    private List<Loan> everOf(String member) {
        return world.stream()
                .filter(l -> !now[0].paper.contains(l))
                .filter(l -> l.member().toString().equals(member))
                .toList();
    }

    /** The last day anything was paid on these loans. */
    private static LocalDate lastOf(List<Loan> loans) {
        return loans.stream()
                .flatMap(l -> l.lent().paid().stream())
                .map(MadeUpBook.Paid::on)
                .max(Comparator.naturalOrder())
                .orElse(null);
    }

    /** What was paid on these loans in all, and of it on the last day; where no last payment is told it was the only one. */
    private static boolean paidOn(List<Loan> loans, String whole, String last, String on) {
        LocalDate d = lastOf(loans);
        return d != null
                && sum(loans, l -> l.paidBy(TODAY)) == money(whole)
                && d.equals(day(on))
                && sum(loans, l -> paid(l, d, d)) == money(last == null ? whole : last);
    }

    private static final java.util.regex.Pattern EACH =
            java.util.regex.Pattern.compile("^The loan of " + U + " given on " + DAY + ": (?:(no payment recorded yet)|"
                    + U + " paid(?:, the last payment " + U + ")?,? on " + DAY + ")$");

    /** Several running loans: each has its own row, with what was paid on it and on no other. */
    private void eachLoan(String heading, List<Row> rows) {
        Matcher h = java.util.regex.Pattern.compile("^What " + M + " has paid on each loan they have now:$")
                .matcher(heading);
        assertThat(h.matches()).as(heading).isTrue();
        List<Loan> all = mine(h.group(1));
        assertThat(rows).as(heading).hasSize(all.size()).hasSizeGreaterThan(1);
        for (Row r : rows) {
            Matcher m = EACH.matcher(r.text());
            assertThat(m.matches()).as(r.text()).isTrue();
            assertThat(all)
                    .as(now[0].name + ": " + r.text())
                    .anyMatch(l -> l.id().equals(r.link().id())
                            && l.lent().principal() == money(m.group(1))
                            && l.lent().on().equals(day(m.group(2)))
                            && (m.group(3) != null
                                    ? l.lent().paid().isEmpty()
                                    : paidOn(List.of(l), m.group(4), m.group(5), m.group(6))));
        }
    }

    private static LocalDate lastUnpaid(Loan l) {
        return l.lent().unpaid(TODAY).stream()
                .filter(u -> u.minor() > 0)
                .map(Unpaid::due)
                .max(Comparator.naturalOrder())
                .orElseThrow();
    }

    /** What was paid already of the instalments of these days. */
    private static long settled(Loan l, LocalDate[] w) {
        long owing = l.lent().schedule().stream()
                .filter(i -> !i.dueDate().isBefore(w[0]) && !i.dueDate().isAfter(w[1]))
                .mapToLong(i -> i.totalMinor())
                .sum();
        return l.writtenOffOn() == null ? owing - due(l, w[0], w[1]) : 0;
    }

    private List<com.rincoltech.bms.lending.insights.LoanRecords.Asked> asked(String branch) {
        return now[0].asked.stream()
                .filter(a -> place.test(a.branchId())
                        && (branch == null || a.branchId().toString().equals(branch)))
                .filter(a -> now[0].own == null)
                .toList();
    }

    private List<com.rincoltech.bms.lending.insights.LoanRecords.Promise> open(String branch, String officer) {
        return now[0].promised.stream()
                .filter(p -> part(branch, officer).stream().anyMatch(l -> l.id().equals(p.loanId())))
                .toList();
    }

    private List<Loan> ending(String branch, String officer, LocalDate until) {
        return running(branch, officer).stream()
                .filter(l -> !lastUnpaid(l).isBefore(TODAY) && !lastUnpaid(l).isAfter(until))
                .toList();
    }

    /** On time, late, and not paid in full, of the instalments that fell due before today. */
    private static int[] habit(List<Loan> loans) {
        int[] out = new int[3];
        for (Loan l : loans) {
            List<Unpaid> items = l.lent().unpaid(TODAY);
            for (int i = 0; i < items.size(); i++) {
                LocalDate due = items.get(i).due();
                if (due.isBefore(TODAY)) {
                    out[
                            items.get(i).minor() > 0
                                    ? 2
                                    : l.lent().unpaid(due).get(i).minor() == 0 ? 0 : 1]++;
                }
            }
        }
        return out;
    }

    private static double part(List<Loan> loans) {
        return (double) sum(loans, AskLookupsTest::late) / sum(loans, AskLookupsTest::owed);
    }

    private Map<UUID, List<Loan>> fair(boolean branches, String branch) {
        Map<UUID, List<Loan>> out =
                running(branch, null).stream().collect(Collectors.groupingBy(l -> branches ? l.branch() : l.officer()));
        out.values().removeIf(v -> v.size() < 5);
        return out;
    }

    private long in(String until) {
        return sum(running(null, null), l -> due(l, TODAY, day(until)));
    }

    /** What was promised out by a day; without the investors where the sentence says they are not counted. */
    private long out(String until, String unseen) {
        long investors = unseen != null
                ? 0
                : now[0].investmentsEnd.headMap(day(until), true).values().stream()
                        .mapToLong(Long::longValue)
                        .sum();
        return investors
                + asked(null).stream()
                        .filter(a -> a.step().equals("approved"))
                        .mapToLong(a -> a.minor())
                        .sum();
    }

    private Figures figures(String branch, LocalDate[] w) {
        List<UUID> of = branch != null
                ? List.of(UUID.fromString(branch))
                : now[0].places.stream().allMatch(place)
                        ? null
                        : now[0].places.stream().filter(place).toList();
        Figures f = now[0].figures(w[0], w[1], of);
        // Interest of the days on paper: a sentence that does not say it stops at the records is false of these days.
        boolean more = !recorded
                && world.stream().anyMatch(l -> now[0].paper.contains(l) && paid(l, w[0], w[1]) + lent(l, w) > 0);
        assertThat(more)
                .as("%s: figures of %s to %s are not the whole", now[0].name, w[0], w[1])
                .isFalse();
        return f;
    }

    private static List<LocalDate> months(String from, String to) {
        LocalDate a = LocalDate.parse("1 " + from, D);
        LocalDate b = LocalDate.parse("1 " + to, D);
        return a.datesUntil(b.plusDays(1), java.time.Period.ofMonths(1)).toList();
    }

    private long measure(String name, String branch, LocalDate month) {
        Figures f = figures(branch, new LocalDate[] {month, month.withDayOfMonth(month.lengthOfMonth())});
        return switch (name.toLowerCase(Locale.ROOT)) {
            case "net income" -> f.interestMinor() + f.feesMinor() - f.expensesMinor() - f.writtenOffMinor();
            case "income from interest, fees and penalties" -> f.interestMinor() + f.feesMinor();
            case "money paid by borrowers" -> f.collectedMinor();
            case "money lent out" -> f.disbursedMinor();
            case "expenses" -> f.expensesMinor();
            default -> throw new AssertionError(name);
        };
    }

    /** Each amount of an explained change is a figure of one of the two periods, or how far apart the same figure is in them. */
    private static boolean explained(String text, Figures now, Figures before) {
        List<Long> known = new ArrayList<>();
        long[] a = {
            now.netMinor(),
            now.grossMinor(),
            now.interestMinor(),
            now.feesMinor(),
            now.expensesMinor(),
            now.writtenOffMinor(),
            now.collectedMinor(),
            now.disbursedMinor()
        };
        long[] b = {
            before.netMinor(),
            before.grossMinor(),
            before.interestMinor(),
            before.feesMinor(),
            before.expensesMinor(),
            before.writtenOffMinor(),
            before.collectedMinor(),
            before.disbursedMinor()
        };
        for (int i = 0; i < a.length; i++) {
            known.addAll(List.of(Math.abs(a[i]), Math.abs(b[i]), Math.abs(a[i] - b[i])));
        }
        String body = text.replaceAll(" The largest kind was .*", "");
        return java.util.regex.Pattern.compile(U)
                .matcher(body)
                .results()
                .allMatch(x -> known.contains(money(x.group(1))));
    }

    // ---- The test ---------------------------------------------------------------------------------------------------

    private static Args args(
            String when,
            UUID branch,
            UUID officer,
            UUID member,
            String order,
            Integer limit,
            Integer days,
            Long amount,
            String measure,
            Integer months) {
        return new Args(when, null, null, branch, officer, member, order, limit, days, amount, measure, months);
    }

    private static final java.util.regex.Pattern FIGURES =
            java.util.regex.Pattern.compile(U + "|\\d+%|" + DAY + "|\\b\\d+ (?:loans?|borrowers?|instalments?)\\b");

    /**
     * Issue #1457: what is told of a person's payments, by what they have. The first of them is the one an owner was misled by:
     * money paid on closed loans stood right after the running one.
     */
    @Test
    void frAia19_whatWasPaidIsToldOfTheLoanItWasPaidOn() {
        LocalDate october = LocalDate.of(2026, 10, 9);
        LocalDate before = LocalDate.of(2026, 5, 4);
        MadeUpBook.Lent runs = MadeUpBook.loan(1, 700_000, 1000, Pattern.MONTHLY, 4, october);
        MadeUpBook.Lent second = MadeUpBook.loan(1, 300_000, 0, Pattern.MONTHLY, 4, october.plusDays(3));
        MadeUpBook.Lent closed =
                MadeUpBook.loan(1, 400_000, 0, Pattern.WEEKLY, 1, before).and(before.plusDays(7), 400_000);
        MadeUpBook.Lent closedToo = MadeUpBook.loan(1, 99_000, 0, Pattern.WEEKLY, 1, LocalDate.of(2026, 9, 24))
                .and(LocalDate.of(2026, 10, 1), 99_000);
        Map<List<MadeUpBook.Lent>, List<String>> table = new LinkedHashMap<>();
        table.put(
                List.of(closed, closedToo, runs),
                List.of(
                        "No payment is recorded yet on the loan M has now.",
                        "M's other loans, now closed: UGX 499,000 paid, the last payment on 1 October."));
        table.put(List.of(runs), List.of("No payment is recorded yet on the loan M has now."));
        table.put(
                List.of(runs.and(october.plusDays(30), 60_000)),
                List.of("M has paid UGX 60,000 on the loan they have now, on 8 November."));
        table.put(
                List.of(closed, runs.and(october.plusDays(30), 60_000).and(october.plusDays(60), 40_000)),
                List.of(
                        "M has paid UGX 100,000 on the loan they have now, the last payment UGX 40,000 on 8 December.",
                        "M's other loan, now closed: UGX 400,000 paid, the last payment on 11 May 2026."));
        table.put(
                List.of(closed, runs, second.and(october.plusDays(40), 75_000)),
                List.of(
                        "What M has paid on each loan they have now:",
                        "The loan of UGX 700,000 given on 9 October: no payment recorded yet",
                        "The loan of UGX 300,000 given on 12 October: UGX 75,000 paid, on 18 November",
                        "M's other loan, now closed: UGX 400,000 paid, the last payment on 11 May 2026."));
        table.put(
                List.of(closed),
                List.of("M's other loan, now closed: UGX 400,000 paid, the last payment on 11 May 2026."));
        table.put(List.of(), List.of("No loan payment from M is recorded yet."));
        table.forEach((loans, said) -> {
            MadeUpLender b = new MadeUpLender("one person");
            UUID place = b.branch("Main Branch");
            UUID officer = b.officer("Dorvik Amsel");
            UUID m = b.member("Veska Mosengo", place);
            loans.forEach(l -> b.lend(m, officer, l));
            now[0] = b;
            AskFound found = new AskLookups(b, b, b, p -> true, new AskCodes()::type)
                    .borrower(args(null, null, null, m, null, null, null, null, null, null));
            assertThat(found.lines().stream()
                            .filter(l -> l.about().startsWith("person_paid"))
                            .flatMap(l -> java.util.stream.Stream.concat(
                                    java.util.stream.Stream.of(l.text()),
                                    l.rows().stream().map(Row::text)))
                            .map(t -> t.replace("{M:" + m + "}", "M")))
                    .containsExactlyElementsOf(said);
            // Right after the loan, in the short form too, no amount of another loan stands without saying so.
            found.lines().stream()
                    .filter(l -> l.about().startsWith("person_paid_"))
                    .forEach(l -> assertThat(l.brief()).matches("(?:Other loans|Another loan), now closed: .*"));
            // Beside the large amount stands one fact.
            found.lines().stream()
                    .filter(l -> l.figure() != null)
                    .forEach(l -> assertThat(l.figure()).matches("UGX [\\d,]+ owed to you"));
        });
    }

    private void readAll(AskFound found) {
        for (Line l : found.lines()) {
            leftOut = l.note() != null;
            assertThat(l.note()).isIn(null, AskLookups.LEFT_OUT);
            String all = l.text() + " " + l.rows().stream().map(Row::text).collect(Collectors.joining(" "));
            if (l.figure() != null) {
                // What stands large over the sentence is an amount of that sentence.
                Matcher f =
                        java.util.regex.Pattern.compile("^" + U + " [a-z ]+$").matcher(l.figure());
                assertThat(f.matches()).as(l.figure()).isTrue();
                assertThat(all).contains("UGX " + f.group(1));
            }
            if (l.brief() != null) {
                // The short form leaves out who and when; every figure, share and day it keeps is one of the whole
                // sentence.
                assertThat(FIGURES.matcher(l.brief())
                                .results()
                                .map(java.util.regex.MatchResult::group)
                                .toList())
                        .as(l.brief())
                        .allMatch(l.text()::contains);
            }
            assertThat(l.covered().text()).isIn(l.bare(), l.cover().lead(l.bare()));
            if (l.rows().isEmpty()) {
                heading = null;
                read(l.text());
            } else {
                rows(l);
            }
        }
    }

    /** A list: each row is true, no row stands twice, and the numbers of its heading are those of its rows. */
    private void rows(Line l) {
        assertThat(l.rows()).extracting(Row::text).doesNotHaveDuplicates();
        String said = covered(l.text());
        List<Loan> of_ = world;
        Predicate<UUID> where = place;
        Matcher named = java.util.regex.Pattern.compile(" at " + B).matcher(said);
        heading = named.find() ? named.group(1) : null;
        Matcher m = java.util.regex.Pattern.compile("^The (?:first )?(\\d+) (?!borrower).*, out of (\\d+)\\b.*")
                .matcher(said);
        if (m.matches()) {
            assertThat(count(m.group(1)))
                    .as(l.text())
                    .isEqualTo(l.rows().size())
                    .isLessThan(count(m.group(2)));
        }
        m = java.util.regex.Pattern.compile("^The (\\d+) borrowers?.*").matcher(said);
        if (m.matches()) {
            assertThat(count(m.group(1))).as(l.text()).isEqualTo(l.rows().size());
        }
        long before = Long.MAX_VALUE;
        for (Row r : l.rows()) {
            String t = r.text();
            world = of_;
            place = where;
            Matcher late = java.util.regex.Pattern.compile("^" + M + ": " + U
                            + " late(?: on (\\d+) loans)?, the oldest by (\\d+) days?(, nothing paid on (?:it|them) yet|, paid some today|, last paid(?: on (?:it|them))? on "
                            + DAY + ")?(; paid some today on another loan|; last paid on " + DAY
                            + " on another loan)?$")
                    .matcher(t);
            Matcher age = java.util.regex.Pattern.compile(
                            "^(1 to 30|31 to 90|More than 90) days late: (\\d+) loans?, with " + U
                                    + " late on (?:it|them)$")
                    .matcher(t);
            if (l.about().equals("late_age")) {
                assertThat(age.matches()).as(t).isTrue();
                String o = named.reset().find() ? named.group(1) : null;
                Matcher with = java.util.regex.Pattern.compile(" with " + O).matcher(said);
                List<Loan> in = lateOnes(o, with.find() ? with.group(1) : null).stream()
                        .filter(x -> days(x) <= 30
                                ? t.startsWith("1 to")
                                : days(x) <= 90 ? t.startsWith("31") : t.startsWith("More"))
                        .toList();
                assertThat(in).as(t).hasSize(count(age.group(2)));
                assertThat(sum(in, AskLookupsTest::late)).as(t).isEqualTo(money(age.group(3)));
            }
            if (late.matches() && late.group(5) != null) {
                // The last payment is told of the person: it is over all their loans, finished ones too.
                LocalDate last = everOf(late.group(1)).stream()
                        .flatMap(x -> x.lent().paid().stream())
                        .map(MadeUpBook.Paid::on)
                        .max(Comparator.naturalOrder())
                        .orElse(null);
                Matcher by = java.util.regex.Pattern.compile(" with " + O).matcher(said);
                LocalDate onThese =
                        lateOnes(named.reset().find() ? named.group(1) : null, by.find() ? by.group(1) : null).stream()
                                .filter(x -> x.member().toString().equals(late.group(1)))
                                .flatMap(x -> x.lent().paid().stream())
                                .map(MadeUpBook.Paid::on)
                                .max(Comparator.naturalOrder())
                                .orElse(null);
                LocalDate first = late.group(6) != null
                        ? day(late.group(6))
                        : late.group(5).contains("today") ? TODAY : null;
                assertThat(first).as(now[0].name + ": " + t).isEqualTo(onThese);
                // A later payment on another loan is told as that, and never left out.
                LocalDate other = late.group(8) != null ? day(late.group(8)) : late.group(7) != null ? TODAY : null;
                assertThat(other).as(now[0].name + ": " + t).isEqualTo(eq(last, onThese) ? null : last);
            }
            if (late.matches()) {
                List<Loan> of = lateOnes(null, null).stream()
                        .filter(x -> x.member().toString().equals(late.group(1)))
                        .toList();
                assertThat(anyPart(
                                of,
                                part -> sum(part, AskLookupsTest::late) == money(late.group(2))
                                        && part.size() == (late.group(3) == null ? 1 : count(late.group(3)))
                                        && part.stream()
                                                        .mapToInt(AskLookupsTest::days)
                                                        .max()
                                                        .orElse(-1)
                                                == count(late.group(4))))
                        .as(now[0].name + ": " + t)
                        .isTrue();
                if (l.text().contains("most late money")) {
                    assertThat(money(late.group(2))).as(l.text()).isLessThanOrEqualTo(before);
                    before = money(late.group(2));
                }
            } else if (l.about().equals("unpaid")) {
                unpaid(said, t);
            } else if (t.matches("^\\{[OB]:.*") || t.contains(" promised ")) {
                row(t);
            }
        }
        if (l.about().equals("unpaid")) {
            silent(said, l.rows());
        }
        if (l.about().equals("late_call")) {
            calls(said, l.rows());
        }
        if (l.about().equals("person_paid")) {
            eachLoan(said, l.rows());
        }
        if (l.about().equals("change_net_income")) {
            sideBySide(said, l.rows());
            table(l);
        }
    }

    /** A row says no more than its heading: it is read against the same part of the business. */
    private void row(String text) {
        for (Shape s : shapes) {
            Matcher m = s.pattern().matcher(text);
            if (m.matches()) {
                assertThat(s.holds().test(m)).as(now[0].name + ": " + text).isTrue();
                return;
            }
        }
        assertThat(text).as("no reader").isNull();
    }

    private static final java.util.regex.Pattern SILENT = java.util.regex.Pattern.compile(
            "^(\\d+) borrowers?" + AT
                    + " (?:has|have) no payment recorded for (.+), on a loan that still owes money from (?:those days|that day).*");

    private Map<UUID, List<Loan>> silent(String heading) {
        Matcher m = SILENT.matcher(heading);
        assertThat(m.matches()).as(heading).isTrue();
        LocalDate[] w = when(m.group(4));
        return running(m.group(2), m.group(3)).stream()
                .filter(l -> due(l, w[0], w[1]) > 0 && paid(l, w[0], w[1]) == 0)
                .collect(Collectors.groupingBy(Loan::member));
    }

    /** The first of a call list has the most late money of the part its heading names, and nobody else's part is meant. */
    private void calls(String heading, List<Row> rows) {
        Matcher m = java.util.regex.Pattern.compile("^Call (?:these )?first" + AT
                        + "(?:, the most late money on top)?( \\(those more than 90 days late are left out\\))?:$")
                .matcher(heading);
        assertThat(m.matches()).as(heading).isTrue();
        Map<UUID, List<Loan>> of =
                lateOnes(m.group(1), m.group(2)).stream().collect(Collectors.groupingBy(Loan::member));
        boolean old = of.values().stream().allMatch(v -> v.stream().anyMatch(l -> days(l) > 90));
        if (!old) {
            of.values().removeIf(v -> v.stream().anyMatch(l -> days(l) > 90));
        }
        long most = of.values().stream()
                .mapToLong(v -> sum(v, AskLookupsTest::late))
                .max()
                .orElseThrow();
        assertThat(rows.getFirst().text())
                .as(now[0].name + ": " + heading)
                .contains(": UGX " + String.format(Locale.ROOT, "%,d", most) + " late");
    }

    /** Everybody who paid nothing in those days is counted, also who paid a part today. */
    private void silent(String heading, List<Row> rows) {
        Matcher m = SILENT.matcher(heading);
        assertThat(m.matches()).isTrue();
        assertThat(count(m.group(1)))
                .as(now[0].name + ": " + heading)
                .isEqualTo(silent(heading).size());
        assertThat(rows.size()).isLessThanOrEqualTo(count(m.group(1)));
    }

    private void unpaid(String heading, String row) {
        Matcher h = SILENT.matcher(heading);
        assertThat(h.matches()).isTrue();
        LocalDate[] w = when(h.group(4));
        Matcher m = java.util.regex.Pattern.compile(
                        "^" + M + ": " + U + " unpaid from (?:those days|that day)(?:, paid on another loan on " + DAY
                                + ")?(?:, after paying " + U + " today)?$")
                .matcher(row);
        assertThat(m.matches()).as(row).isTrue();
        List<Loan> of = silent(heading).get(UUID.fromString(m.group(1)));
        assertThat(sum(of, l -> due(l, w[0], w[1]))).as(row).isEqualTo(money(m.group(2)));
        assertThat(sum(of, l -> paid(l, TODAY, TODAY))).as(row).isEqualTo(m.group(4) == null ? 0 : money(m.group(4)));
        LocalDate other = everOf(m.group(1)).stream()
                .filter(l -> !of.contains(l))
                .flatMap(l -> l.lent().paid().stream())
                .map(MadeUpBook.Paid::on)
                .filter(d -> !d.isBefore(w[0]) && !d.isAfter(w[1]))
                .max(Comparator.naturalOrder())
                .orElse(null);
        assertThat(m.group(3) == null ? null : day(m.group(3))).as(row).isEqualTo(other);
    }

    private int everything(MadeUpLender b) {
        now[0] = b;
        whole();
        AskLookups k = new AskLookups(b, b, b, p -> true, new AskCodes()::type);
        List<UUID> branches = new ArrayList<>(b.reach().branches().keySet());
        branches.addFirst(null);
        List<UUID> officers = new ArrayList<>(b.officers);
        officers.addFirst(null);
        List<AskFound> all = new ArrayList<>();
        for (UUID p : branches) {
            all.add(k.overview(args(null, p, null, null, null, null, null, null, null, null)));
            all.add(k.officers(args(null, p, null, null, null, null, null, null, null, null)));
            all.add(k.promises(args(null, p, null, null, null, null, null, null, null, null)));
            all.add(k.applications(args(null, p, null, null, null, null, null, null, null, null)));
            for (UUID o : officers) {
                Args a = args(null, p, o, null, null, 4, null, null, null, null);
                all.addAll(List.of(k.late(a), k.owes(a), k.ending(a)));
                all.add(k.late(args(null, p, o, null, "days", 10, null, null, null, null)));
                if (o != null) {
                    all.add(k.officers(a));
                }
            }
            for (String w : AskWhen.AHEAD) {
                all.add(k.due(args(w, p, null, null, null, 3, null, null, null, null)));
                all.add(k.due(args(w, p, b.officers.getLast(), null, null, 3, null, null, null, null)));
            }
            for (String w : AskWhen.PAST) {
                Args a = args(w, p, null, null, null, 3, null, null, null, null);
                all.addAll(List.of(k.received(a), k.given(a), k.finished(a), k.income(a)));
                all.add(k.received(args(w, p, b.officers.getLast(), null, null, 3, null, null, null, null)));
            }
            for (String measure : List.of("net_income", "income", "collected", "lent", "expenses")) {
                all.add(k.months(args(null, p, null, null, null, null, null, null, measure, 7)));
            }
        }
        b.memberBranch
                .keySet()
                .forEach(m -> all.add(k.borrower(args(null, null, null, m, null, null, null, null, null, null))));
        all.add(k.branches(Args.NONE));
        all.add(k.savings(Args.NONE));
        // One branch on the screen: what is told of every branch says so.
        AskLookups one = new AskLookups(b, b, b, p -> true, new AskCodes()::type, b.places.getLast());
        all.addAll(List.of(
                one.cash(Args.NONE),
                one.savings(Args.NONE),
                one.watched(),
                one.overview(Args.NONE),
                one.late(Args.NONE),
                one.income(Args.NONE)));
        all.add(k.watched());
        for (Integer d : List.of(7, 14, 30)) {
            all.add(k.cash(args(null, null, null, null, null, null, d, 5_000_000L, null, null)));
        }
        all.forEach(this::readAll);
        return all.stream().mapToInt(f -> f.lines().size()).sum();
    }

    @Test
    void frAia19_everySentenceIsTrueOfTheRecords() {
        int read = 0;
        for (String name :
                List.of("market", "tiny", "salary", "new", "market@manager", "salary@manager", "market@officer")) {
            read += everything(MadeUpLender.business(name));
        }
        for (int seed = 0; seed < 150; seed++) {
            read += everything(random(seed));
        }
        assertThat(read).isGreaterThan(50_000);
    }

    @Test
    void frAia19_aSentenceThatIsNotTrueIsSeen() {
        // The reader itself: the faults of earlier checkers, each made of a true sentence.
        everything(MadeUpLender.business("market"));
        AskLookups k = new AskLookups(now[0], now[0], now[0], p -> true, new AskCodes()::type);
        for (Line l : k.late(Args.NONE).lines()) {
            if (l.rows().isEmpty() && l.text().contains("UGX")) {
                assertFalse(l.text().replaceFirst("UGX (\\d)", "UGX 9$1"));
            }
            if (l.text().contains(" more than ")) {
                assertFalse(l.text().replace(" more than ", " less than "));
            }
        }
        assertFalse("No loan is late: all 67 running loans are paid up to yesterday.");
        assertFalse("Everyone has paid.");
    }

    /** The reader sees a sentence that leaves out how far the records go: each such line, without those words, is not true. */
    @Test
    void frAia21_aSentenceWithoutItsCoverIsSeen() {
        now[0] = MadeUpLender.business("market@manager");
        AskLookups manager = new AskLookups(now[0], now[0], now[0], p -> true, new AskCodes()::type);
        for (AskFound f : List.of(manager.late(Args.NONE), manager.owes(Args.NONE), manager.due(Args.NONE))) {
            Line l = f.lines().getFirst();
            read(l.text());
            assertThat(l.cover().place()).isNotNull();
            assertFalse(l.bare());
        }
        now[0] = MadeUpLender.business("new");
        AskLookups fresh = new AskLookups(now[0], now[0], now[0], p -> true, new AskCodes()::type);
        Args earlier = args("last_90_days", null, null, null, null, null, null, null, null, null);
        for (AskFound f : List.of(fresh.received(earlier), fresh.given(earlier), fresh.finished(earlier))) {
            Line l = f.lines().getFirst();
            read(l.text());
            assertThat(l.cover().since()).isNotNull();
            assertFalse(l.bare());
        }
    }

    private void assertFalse(String text) {
        assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> read(text)))
                .as(text)
                .isInstanceOf(AssertionError.class);
    }
}
