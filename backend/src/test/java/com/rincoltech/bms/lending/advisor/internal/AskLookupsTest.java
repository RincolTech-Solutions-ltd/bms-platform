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
        if (r.nextInt(5) == 0) {
            b.completeSince = TODAY.minusDays(r.nextInt(120));
        }
        if (r.nextInt(4) == 0) {
            b.expenses.clear();
        }
        if (r.nextInt(3) == 0) {
            // Ties: the same loan to several people.
            UUID place = b.places.getFirst();
            for (int i = 0; i < 2 + r.nextInt(4); i++) {
                b.lend(
                        b.member("Tied Number" + i, place),
                        b.officers.getFirst(),
                        MadeUpBook.loan(i, 9_000_000, 1000, Pattern.MONTHLY, 4, TODAY.minusDays(40)));
            }
        }
        return b;
    }

    private final MadeUpLender[] now = new MadeUpLender[1];

    private List<Loan> running(String branch, String officer) {
        return now[0].loans.stream()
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

    private void read(String text) {
        boolean known = false;
        for (Shape s : shapes) {
            Matcher m = s.pattern().matcher(text);
            if (m.matches()) {
                known = true;
                assertThat(s.holds().test(m))
                        .as("%s: \"%s\" by %s", now[0].name, text, s.pattern())
                        .isTrue();
            }
        }
        assertThat(known).as("%s: no reader for \"%s\"", now[0].name, text).isTrue();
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
        if (tail.isEmpty()) {
            return !held;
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
                "(\\d+|All|The 1) (?:of the " + N + " running loans|" + N + " loans running|running loan)" + AT
                        + " (?:is|are) late: " + U + ",? (?:which is|or) " + SHARE + " of (?:the " + U
                        + " borrowers still owe|what is owed)\\.",
                m -> {
                    List<Loan> all = running(m.group(4), m.group(5));
                    List<Loan> late = lateOnes(m.group(4), m.group(5));
                    String n = m.group(1);
                    return (n.equals("All")
                                    ? count(m.group(3)) == all.size() && late.size() == all.size() && all.size() > 1
                                    : n.equals("The 1")
                                            ? all.size() == 1 && late.size() == 1
                                            : count(n) == late.size()
                                                    && count(m.group(2)) == all.size()
                                                    && late.size() < all.size())
                            && money(m.group(6)) == sum(late, AskLookupsTest::late)
                            && m.group(7).equals(share(sum(late, AskLookupsTest::late), sum(all, AskLookupsTest::owed)))
                            && (m.group(8) == null || money(m.group(8)) == sum(all, AskLookupsTest::owed));
                });
        shape(
                "Not everyone is up to date" + AT
                        + ": (?:every running loan is late|(\\d+) of the (\\d+) running loans (?:is|are) late), with "
                        + U + " not paid on time\\.",
                m -> {
                    List<Loan> all = running(m.group(1), m.group(2));
                    List<Loan> late = lateOnes(m.group(1), m.group(2));
                    return (m.group(3) == null
                                    ? late.size() == all.size()
                                    : count(m.group(3)) == late.size() && count(m.group(4)) == all.size())
                            && money(m.group(5)) == sum(late, AskLookupsTest::late);
                });
        shape(
                "No loan is late" + AT + ": (?:the 1 running loan has|all " + N
                        + " loans running have) paid everything that fell due before today\\.",
                m -> lateOnes(m.group(1), m.group(2)).isEmpty()
                        && running(m.group(1), m.group(2)).size() == (m.group(3) == null ? 1 : count(m.group(3))));
        shape(
                "There are no running loans" + AT + ", so none is late\\.",
                m -> running(m.group(1), m.group(2)).isEmpty());
        shape(
                M + " has the most late money" + AT + ": " + U + "( on \\d+ loans)?, " + SHARE
                        + " of the late money\\.",
                m -> most(
                        m.group(1),
                        m.group(4),
                        m.group(5),
                        m.group(6),
                        by(lateOnes(m.group(2), m.group(3)), AskLookupsTest::late),
                        lateOnes(m.group(2), m.group(3))));
        shape(
                M + " owes the most" + AT + ": " + U + "( on \\d+ loans)?, " + SHARE + " of all that borrowers owe\\.",
                m -> most(
                        m.group(1),
                        m.group(4),
                        m.group(5),
                        m.group(6),
                        by(running(m.group(2), m.group(3)), AskLookupsTest::owed),
                        running(m.group(2), m.group(3))));
        shape("Only " + M + " (has late money|owes)" + AT + ": " + U + "\\.", m -> {
            boolean lateOnly = m.group(2).startsWith("has");
            Map<UUID, Long> of = lateOnly
                    ? by(lateOnes(m.group(3), m.group(4)), AskLookupsTest::late)
                    : by(running(m.group(3), m.group(4)), AskLookupsTest::owed);
            return of.size() == 1 && eq(of.get(UUID.fromString(m.group(1))), money(m.group(5)));
        });
        shape("(\\{M:.*\\}) (have the most late money|owe the most)" + AT + ", " + U + " each\\.", m -> {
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
        shape("(\\d+) borrowers are level at the top, with " + U + " each\\.", m -> {
            // Said of late money or of what is owed: true of one of them, for the whole business or a part the lookup
            // named.
            return java.util.stream.Stream.concat(
                            java.util.stream.Stream.of((String) null),
                            now[0].places.stream().map(UUID::toString))
                    .flatMap(p -> java.util.stream.Stream.concat(
                                    java.util.stream.Stream.of((String) null),
                                    now[0].officers.stream().map(UUID::toString))
                            .flatMap(o -> java.util.stream.Stream.of(
                                    by(lateOnes(p, o), AskLookupsTest::late), by(running(p, o), AskLookupsTest::owed))))
                    .anyMatch(of -> of.values().stream()
                                            .filter(v -> v == money(m.group(2)))
                                            .count()
                                    == count(m.group(1))
                            && of.values().stream().allMatch(v -> v <= money(m.group(2))));
        });
        shape(
                "Late money" + AT + " is " + U + " today, (?:the same as|" + U + " (more|less) than) on " + DAY + "\\.",
                m -> change(m.group(1), money(m.group(3)), m.group(4), m.group(5), m.group(6)));
        shape(
                "That is (?:the same as|" + U + " (more|less) than) on " + DAY + "\\.",
                m -> java.util.stream.Stream.concat(
                                java.util.stream.Stream.of((String) null),
                                now[0].places.stream().map(UUID::toString))
                        .anyMatch(p -> change(
                                p, sum(lateOnes(p, null), AskLookupsTest::late), m.group(1), m.group(2), m.group(3))));
        shape("(\\d+) loans?" + AT + " (?:has|have) been late for a week or less, with " + U + " not paid\\.", m -> {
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
                "To " + M + " you could say: \"Good day\\. " + U
                        + " on your loan is late, and the first of it was due on " + DAY
                        + "\\. Which day this week can you pay, and how much\\?\"",
                m -> {
                    // The lookup may be of one branch or officer: the amount is of the loans of this member in it.
                    List<Loan> mine = lateOnes(null, null).stream()
                            .filter(l -> l.member().toString().equals(m.group(1)))
                            .toList();
                    return anyPart(
                            mine,
                            part -> sum(part, AskLookupsTest::late) == money(m.group(2))
                                    && ChronoUnit.DAYS.between(day(m.group(3)), TODAY)
                                            == part.stream()
                                                    .mapToInt(AskLookupsTest::days)
                                                    .max()
                                                    .orElse(-1));
                });
        // What is owed
        shape("(\\d+) borrowers?" + AT + " owes? you " + U + "(?: in all,)? on (\\d+) loans?\\.", m -> {
            List<Loan> all = running(m.group(2), m.group(3));
            return by(all, AskLookupsTest::owed).size() == count(m.group(1))
                    && all.size() == count(m.group(5))
                    && sum(all, AskLookupsTest::owed) == money(m.group(4));
        });
        shape(
                "No borrower" + AT + " owes you anything on a loan now\\.",
                m -> running(m.group(1), m.group(2)).isEmpty());
        shape(
                "There is no running loan" + AT + " now\\.",
                m -> running(m.group(1), m.group(2)).isEmpty());
        shape(
                "None of what is owed" + AT + " is late\\.",
                m -> lateOnes(m.group(1), m.group(2)).isEmpty());
        shape(
                "Of the " + U + " owed" + AT + ", " + U + " is late\\.",
                m -> money(m.group(1)) == sum(running(m.group(2), m.group(3)), AskLookupsTest::owed)
                        && money(m.group(4)) == sum(running(m.group(2), m.group(3)), AskLookupsTest::late));
        shape("The 10 borrowers" + AT + " who owe the most hold " + SHARE + " of all that is owed\\.", m -> {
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
        shape(U + " falls due from borrowers" + AT + " " + WHEN + ", on (\\d+) loans?\\.", m -> {
            LocalDate[] w = when(m.group(4));
            List<Loan> in = running(m.group(2), m.group(3)).stream()
                    .filter(l -> due(l, w[0], w[1]) > 0)
                    .toList();
            return in.size() == count(m.group(5)) && sum(in, l -> due(l, w[0], w[1])) == money(m.group(1));
        });
        shape("Nothing falls due from borrowers" + AT + " " + WHEN + "\\.", m -> {
            LocalDate[] w = when(m.group(3));
            return sum(running(m.group(1), m.group(2)), l -> due(l, w[0], w[1])) == 0;
        });
        shape(
                "The next day something falls due" + AT + " after that is " + DAY + "\\.",
                m -> sum(running(m.group(1), m.group(2)), l -> due(l, day(m.group(3)), day(m.group(3)))) > 0);
        shape("The next money due" + AT + " is " + U + ", (?:today, |on [A-Z][a-z]+ )" + DAY + ", from (.+)\\.", m -> {
            LocalDate d = day(m.group(4));
            List<Loan> on = running(m.group(1), m.group(2)).stream()
                    .filter(l -> due(l, d, d) > 0)
                    .toList();
            boolean first =
                    d.equals(TODAY) || sum(running(m.group(1), m.group(2)), l -> due(l, TODAY, d.minusDays(1))) == 0;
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
        shape("The day with the most due" + AT + " " + WHEN + " is ([A-Z][a-z]+) " + DAY + ", with " + U + "\\.", m -> {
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
                "(\\d+|Every loan with) ?(?:of the (\\d+) loans? with)? ?money due" + AT + " " + WHEN
                        + " (?:is|are) already late with an earlier payment\\.",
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
        shape("What falls due" + AT + " " + WHEN + " and what is already late come to " + U + " together\\.", m -> {
            LocalDate[] w = when(m.group(3));
            return sum(running(m.group(1), m.group(2)), l -> due(l, w[0], w[1]) + late(l)) == money(m.group(4));
        });
        // In and out
        shape(
                "(?:No borrower" + AT + " paid anything|Borrowers" + AT + " paid " + U + ") " + WHEN
                        + "(?:, on (\\d+) loans?)?\\.((?: That is| There was| It was).*)?",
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
                "You lent out (?:nothing|" + U + ")" + AT + " " + WHEN
                        + "(?:, in (\\d+) loans?)?\\.((?: That is| There was| It was).*)?",
                m -> {
                    LocalDate[] w = when(m.group(4));
                    List<Loan> of = part(m.group(2), m.group(3));
                    long is = sum(of, l -> lent(l, w));
                    return is == (m.group(1) == null ? 0 : money(m.group(1)))
                            && (m.group(5) == null
                                    || of.stream().filter(l -> lent(l, w) > 0).count() == count(m.group(5)))
                            && against(m.group(6) == null ? "" : m.group(6), is, w, d -> sum(of, l -> lent(l, d)));
                });
        shape("The average loan given" + AT + " " + WHEN + " was " + U + "\\.", m -> {
            LocalDate[] w = when(m.group(3));
            List<Loan> of = part(m.group(1), m.group(2)).stream()
                    .filter(l -> lent(l, w) > 0)
                    .toList();
            return Math.round((double) sum(of, l -> lent(l, w)) / of.size()) == money(m.group(4));
        });
        shape(
                "A fair comparison with (.+) is not possible: BMS has held the whole loan book only since " + DAY
                        + "\\.",
                m -> now[0].completeSince.isAfter(when(m.group(1))[0]) && now[0].completeSince.equals(day(m.group(2))));
        shape(
                "(?:Every running loan" + AT
                        + " with money still unpaid from (.+) had at least one payment in those days"
                        + "|Nothing that fell due from (.+) is still unpaid on a running loan" + AT + ")\\.",
                m -> {
                    boolean every = m.group(3) != null;
                    LocalDate[] w = when(every ? m.group(3) : m.group(4));
                    List<Loan> owing =
                            running(every ? m.group(1) : m.group(5), every ? m.group(2) : m.group(6)).stream()
                                    .filter(l -> due(l, w[0], w[1]) > 0)
                                    .toList();
                    return every
                            ? !owing.isEmpty()
                                    && owing.stream()
                                            .allMatch(l -> paid(l, w[0], w[0].isAfter(w[1]) ? w[1] : maxDay(w[1])) > 0)
                            : owing.isEmpty();
                });
        // Paid off
        shape(
                "(?:No loan|(\\d+) loans?)" + AT + " (?:was|were) paid off " + WHEN + "\\.",
                m -> off(m.group(2), when(m.group(4))).size() == (m.group(1) == null ? 0 : count(m.group(1))));
        shape(
                "Every borrower" + AT + " who paid off a loan " + WHEN + " has another running now\\.",
                m -> off(m.group(1), when(m.group(3))).stream()
                        .allMatch(l -> running(null, null).stream()
                                .anyMatch(r -> r.member().equals(l.member()))));
        // One person
        shape(
                M + " has no running loan now, so owes nothing on one\\.",
                m -> mine(m.group(1)).isEmpty());
        shape(
                M + " owes " + U + "(?: on (\\d+) loans)?\\. (?:Nothing is late\\.|" + U
                        + " of it is late, by (\\d+) days?( at most)?\\.)",
                m -> {
                    List<Loan> l = mine(m.group(1));
                    return sum(l, AskLookupsTest::owed) == money(m.group(2))
                            && l.size() == (m.group(3) == null ? 1 : count(m.group(3)))
                            && sum(l, AskLookupsTest::late) == (m.group(4) == null ? 0 : money(m.group(4)))
                            && (m.group(5) == null
                                    || l.stream()
                                                    .mapToInt(AskLookupsTest::days)
                                                    .max()
                                                    .orElse(0)
                                            == count(m.group(5)));
                });
        shape(
                M + " got a loan of " + U + ", given on " + DAY + "\\. Its last instalment (is|was) due on " + DAY
                        + "\\.",
                m -> mine(m.group(1)).stream()
                        .anyMatch(l -> l.lent().principal() == money(m.group(2))
                                && l.lent().on().equals(day(m.group(3)))
                                && lastDue(l).equals(day(m.group(5)))
                                && m.group(4).equals(lastDue(l).isBefore(TODAY) ? "was" : "is")));
        shape(M + "'s next instalment is " + U + ", due (?:(today)|on " + DAY + ")\\.", m -> {
            LocalDate d = m.group(3) != null ? TODAY : day(m.group(4));
            return mine(m.group(1)).stream().anyMatch(l -> due(l, d, d) == money(m.group(2)))
                    && (d.equals(TODAY) || sum(mine(m.group(1)), l -> due(l, TODAY, d.minusDays(1))) == 0);
        });
        shape(
                M + " (?:has made no loan payment yet|last paid on " + DAY + ", " + U + ", and has paid " + U
                        + " on loans in all)\\.",
                m -> {
                    List<MadeUpBook.Paid> p = everOf(m.group(1)).stream()
                            .flatMap(l -> l.lent().paid().stream())
                            .toList();
                    if (m.group(2) == null) {
                        return p.isEmpty();
                    }
                    LocalDate last = p.stream()
                            .map(MadeUpBook.Paid::on)
                            .max(Comparator.naturalOrder())
                            .orElseThrow();
                    return last.equals(day(m.group(2)))
                            && p.stream()
                                            .filter(x -> x.on().equals(last))
                                            .mapToLong(MadeUpBook.Paid::minor)
                                            .sum()
                                    == money(m.group(3))
                            && p.stream().mapToLong(MadeUpBook.Paid::minor).sum() == money(m.group(4));
                });
        shape(
                M
                        + " paid (\\d+) instalments? on time and (none|\\d+) late so far(?:, and (\\d+) that fell due (?:is|are) not paid in full)?\\.",
                m -> {
                    int[] h = habit(everOf(m.group(1)));
                    return h[0] == count(m.group(2))
                            && h[1] == number(m.group(3))
                            && h[2] == (m.group(4) == null ? 0 : count(m.group(4)));
                });
        shape(
                M + " has (?:not paid off a loan with you before|paid off (\\d+) loans? before, " + U + " in all)\\.",
                m -> {
                    List<Loan> done = everOf(m.group(1)).stream()
                            .filter(l -> l.writtenOffOn() == null && owed(l) == 0)
                            .toList();
                    return done.size() == (m.group(2) == null ? 0 : count(m.group(2)))
                            && (m.group(3) == null || sum(done, l -> l.lent().principal()) == money(m.group(3)));
                });
        shape(
                "(\\d+) loans? of " + M + " (?:was|were) written off\\.",
                m -> everOf(m.group(2)).stream()
                                .filter(l -> l.writtenOffOn() != null)
                                .count()
                        == count(m.group(1)));
        shape(
                M + " promised " + U + "(?: by " + DAY + "| for (today))(, and the promise is still open)?\\.?",
                m -> now[0].promised.stream()
                        .anyMatch(p -> p.memberId().toString().equals(m.group(1))
                                && p.minor() == money(m.group(2))
                                && p.on().equals(m.group(4) != null ? TODAY : day(m.group(3)))
                                && (m.group(5) != null) == p.on().isBefore(TODAY)));
        shape(
                "No promise to pay" + AT + " is open now\\.",
                m -> now[0].promises(m.group(1) == null ? null : UUID.fromString(m.group(1)))
                        .isEmpty());
        shape(
                "(\\d+) promises? to pay (?:is|are) open, " + U
                        + " in all\\. The day has passed for (none|\\d+), and (none|\\d+) (?:is|are) for today\\.",
                m -> now[0].promised.size() == count(m.group(1))
                        && now[0].promised.stream().mapToLong(p -> p.minor()).sum() == money(m.group(2))
                        && now[0].promised.stream()
                                        .filter(p -> p.on().isBefore(TODAY))
                                        .count()
                                == number(m.group(3))
                        && now[0].promised.stream()
                                        .filter(p -> p.on().equals(TODAY))
                                        .count()
                                == number(m.group(4)));
        // Officers and branches
        String side = ": (\\d+) running loans?, " + U + " owed, (?:nothing late|" + U + " late on (\\d+) loans?, "
                + SHARE + " of what is owed)(?:\\. Paid in this month: " + U + ")?\\.?";
        shape(
                "\\{([OB]):([0-9a-f-]{36})\\}" + side,
                m -> anySide(
                        m.group(1),
                        m.group(2),
                        of -> of.size() == count(m.group(3))
                                && sum(of, AskLookupsTest::owed) == money(m.group(4))
                                && sum(of, AskLookupsTest::late) == (m.group(5) == null ? 0 : money(m.group(5)))
                                && (m.group(6) == null
                                        || of.stream().filter(l -> late(l) > 0).count() == count(m.group(6)))
                                && (m.group(7) == null
                                        || share(sum(of, AskLookupsTest::late), sum(of, AskLookupsTest::owed))
                                                .equals(m.group(7)))));
        shape(
                "Of the (\\d+) (loan officers|branches) with 5 or more running loans" + AT
                        + ", \\{[OB]:([0-9a-f-]{36})\\} has the (smallest|largest) part late: (?:nothing of the " + U
                        + " owed|" + U + " of the " + U + " owed, " + SHARE + ")\\.",
                m -> {
                    Map<UUID, List<Loan>> fair = fair(m.group(2).equals("branches"), m.group(3));
                    List<Loan> its = fair.get(UUID.fromString(m.group(5)));
                    double part = part(its);
                    boolean best = m.group(6).equals("smallest");
                    return fair.size() == count(m.group(1))
                            && fair.entrySet().stream()
                                    .filter(e -> !e.getKey().toString().equals(m.group(5)))
                                    .allMatch(e -> best ? part(e.getValue()) > part : part(e.getValue()) < part)
                            && (m.group(7) != null
                                    ? sum(its, AskLookupsTest::late) == 0
                                            && sum(its, AskLookupsTest::owed) == money(m.group(7))
                                    : sum(its, AskLookupsTest::late) == money(m.group(8))
                                            && sum(its, AskLookupsTest::owed) == money(m.group(9))
                                            && share(money(m.group(8)), money(m.group(9)))
                                                    .equals(m.group(10)));
                });
        shape(
                "Of the (\\d+) (loan officers|branches) with 5 or more running loans" + AT
                        + ", (?:all have the same part of their money late, .+|(.+) are level with the (smallest|largest) part late, .+)\\.",
                m -> {
                    Map<UUID, List<Loan>> fair = fair(m.group(2).equals("branches"), m.group(3));
                    double edge = m.group(6) == null || m.group(6).equals("smallest")
                            ? fair.values().stream()
                                    .mapToDouble(AskLookupsTest::part)
                                    .min()
                                    .orElseThrow()
                            : fair.values().stream()
                                    .mapToDouble(AskLookupsTest::part)
                                    .max()
                                    .orElseThrow();
                    long level = fair.entrySet().stream()
                            .filter(e -> part(e.getValue()) == edge
                                    && (m.group(5) == null
                                            || m.group(5).contains(e.getKey().toString())))
                            .count();
                    return fair.size() == count(m.group(1))
                            && level
                                    == fair.values().stream()
                                            .filter(v -> part(v) == edge)
                                            .count()
                            && (m.group(5) != null || level == fair.size());
                });
        shape(
                "Of the (\\d+) loan officers with 5 or more running loans" + AT + ", borrowers of " + O
                        + " paid the most this month so far, " + U + ", with " + U + " still owed\\.",
                m -> {
                    Map<UUID, List<Loan>> fair = fair(false, m.group(2));
                    LocalDate first = TODAY.withDayOfMonth(1);
                    ToLongFunction<String> took = o -> sum(part(m.group(2), o), l -> paid(l, first, TODAY));
                    return took.applyAsLong(m.group(4)) == money(m.group(5))
                            && sum(fair.get(UUID.fromString(m.group(4))), AskLookupsTest::owed) == money(m.group(6))
                            && fair.keySet().stream()
                                    .filter(o -> !o.toString().equals(m.group(4)))
                                    .allMatch(o -> took.applyAsLong(o.toString()) < money(m.group(5)));
                });
        shape(
                "Officers cannot be compared fairly" + AT + ": (none has|only one has) 5 or more running loans\\.",
                m -> fair(false, m.group(1)).size() == (m.group(3).startsWith("none") ? 0 : 1));
        shape(
                "(\\d+) officers?" + AT
                        + " with fewer than 5 running loans (?:is|are) left out of the comparison: one borrower would decide it\\.",
                m -> running(m.group(2), null).stream()
                                        .map(Loan::officer)
                                        .distinct()
                                        .count()
                                - fair(false, m.group(2)).size()
                        == count(m.group(1)));
        shape(
                "Officers do not all have the same kind of borrowers, so late loans are a reason to ask, not proof of poor work\\.",
                m -> true);
        shape(
                O + " is not the officer of any running loan" + AT + " now\\.",
                m -> running(m.group(2), m.group(1)).isEmpty());
        shape(
                O + " has fewer than 5 running loans" + AT + ", too few to compare fairly\\.",
                m -> running(m.group(2), m.group(1)).size() < 5);
        shape(
                O
                        + " (?:has the|is level with the) smallest part late of the (\\d+) officers with 5 or more running loans"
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
                        + " (?:has|have) a smaller part late than " + O + "\\.",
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
                "There is only one open branch you can see, so there is nothing to compare\\.",
                m -> now[0].places.size() == 1);
        shape(B + " is the branch owed the most: " + U + " on (\\d+) loans?\\.", m -> {
            List<Loan> its = running(m.group(1), null);
            return sum(its, AskLookupsTest::owed) == money(m.group(2))
                    && its.size() == count(m.group(3))
                    && now[0].places.stream()
                            .filter(p -> !p.toString().equals(m.group(1)))
                            .allMatch(p -> sum(running(p.toString(), null), AskLookupsTest::owed) < money(m.group(2)));
        });
        shape(
                "(\\d+) open branch(?:es have| has) no running loan\\.",
                m -> now[0].places.stream()
                                .filter(p -> running(p.toString(), null).isEmpty())
                                .count()
                        == count(m.group(1)));
        // Ending, waiting, cash
        shape(
                "No running loan" + AT + " has its last instalment due from today to " + DAY + "\\.",
                m -> ending(m.group(1), m.group(2), day(m.group(3))).isEmpty());
        shape(
                "(\\d+) running loans?" + AT + " (?:has its|have their) last instalment due from today to " + DAY
                        + ", with " + U + " still to pay\\.",
                m -> ending(m.group(2), m.group(3), day(m.group(4))).size() == count(m.group(1))
                        && sum(ending(m.group(2), m.group(3), day(m.group(4))), AskLookupsTest::owed)
                                == money(m.group(5)));
        shape(
                "(\\d+) running loans?" + AT + " (?:is|are) already past the last instalment day, with " + U
                        + " still to pay\\.",
                m -> {
                    List<Loan> over = running(m.group(2), m.group(3)).stream()
                            .filter(l -> lastUnpaid(l).isBefore(TODAY))
                            .toList();
                    return over.size() == count(m.group(1)) && sum(over, AskLookupsTest::owed) == money(m.group(4));
                });
        shape(
                "No loan application" + AT + " is waiting now\\.",
                m -> now[0].applications(m.group(1) == null ? null : UUID.fromString(m.group(1)))
                        .isEmpty());
        shape("(\\d+) loan applications? (?:is|are) waiting" + AT + ", " + U + " in all\\.", m -> {
            var in = now[0].applications(m.group(2) == null ? null : UUID.fromString(m.group(2)));
            return in.size() == count(m.group(1))
                    && in.stream().mapToLong(a -> a.minor()).sum() == money(m.group(4));
        });
        shape(
                "If every borrower pays on the day, " + U + " comes in by " + DAY
                        + "\\. Already promised out: (nothing|.+)\\.",
                m -> sum(running(null, null), l -> due(l, TODAY, day(m.group(2)))) == money(m.group(1))
                        && java.util.regex.Pattern.compile(U)
                                        .matcher(m.group(3))
                                        .results()
                                        .mapToLong(x -> money(x.group(1)))
                                        .sum()
                                == out(day(m.group(2))));
        shape(
                "If every borrower pays on the day, what comes in by " + DAY + " covers what is promised out, with " + U
                        + " over\\.",
                m -> sum(running(null, null), l -> due(l, TODAY, day(m.group(1)))) - out(day(m.group(1)))
                        == money(m.group(2)));
        shape(
                "Even if every borrower pays on the day, what comes in by " + DAY + " is " + U
                        + " short of what is promised out\\.",
                m -> out(day(m.group(1))) - sum(running(null, null), l -> due(l, TODAY, day(m.group(1))))
                        == money(m.group(2)));
        shape(
                "To lend " + U + " more you could use money that is due by " + DAY + ", if it is paid: " + U
                        + " would be over after what is promised out\\.",
                m -> sum(running(null, null), l -> due(l, TODAY, day(m.group(2))))
                                - out(day(m.group(2)))
                                - money(m.group(1))
                        == money(m.group(3)));
        shape(
                "To lend " + U + " more, money that is due by " + DAY
                        + " is not enough after what is promised out\\. You would need at least " + U
                        + " in hand already\\.",
                m -> money(m.group(1))
                                + out(day(m.group(2)))
                                - sum(running(null, null), l -> due(l, TODAY, day(m.group(2))))
                        == money(m.group(3)));
        shape(
                U + " on (\\d+) loans? is already late, so do not count on every borrower paying on the day\\.",
                m -> lateOnes(null, null).size() == count(m.group(2))
                        && sum(lateOnes(null, null), AskLookupsTest::late) == money(m.group(1)));
        shape(
                "This does not include the cash and bank money you hold now, which the assistant cannot see\\.",
                m -> true);
        // Savings and investors
        shape("You hold " + U + " of members' savings\\.", m -> now[0].others.savingsMinor() == money(m.group(1)));
        shape(
                "Members saved " + U + " and withdrew " + U + " .+\\.",
                m -> now[0].others.savedMinor() == money(m.group(1))
                        && now[0].others.withdrawnMinor() == money(m.group(2)));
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
                "(\\d+) investments? (?:has|have) already ended and (?:is|are) not paid back or renewed: " + U
                        + "(?:, the first)?,? since " + DAY + "\\.",
                m -> now[0].others.ended() == count(m.group(1))
                        && now[0].others.endedMinor() == money(m.group(2))
                        && now[0].others.endedFirst().equals(day(m.group(3))));
        // Income
        shape(
                "(You made a loss of|Your net income was) " + U + AT + " " + WHEN + ": " + U
                        + " from interest, fees and penalties(?:, with no expenses recorded(?: for this branch)?|, less "
                        + U
                        + " of expenses)(?: and less " + U + " of loans written off)?\\.",
                m -> {
                    LocalDate[] w = when(m.group(5));
                    Figures f = figures(m.group(3), w);
                    long lost = m.group(8) == null ? 0 : money(m.group(8));
                    long spent = m.group(7) == null ? 0 : money(m.group(7));
                    long gross = money(m.group(6));
                    long net = m.group(1).startsWith("You made") ? -money(m.group(2)) : money(m.group(2));
                    return gross == f.interestMinor() + f.feesMinor()
                            && spent == f.expensesMinor()
                            && lost == f.writtenOffMinor()
                            && net == gross - spent - lost;
                });
        shape("Comparing (.+) with (.+?)" + AT + ": (.+)", m -> {
            LocalDate[] w = when(m.group(1));
            LocalDate[] b = when(m.group(2));
            // What follows is a sentence of ExplainMenu, which ExplainMenuTest reads back in every phrasing: here, that
            // its
            // amounts are of these two periods and of this branch, and that its direction is theirs.
            return eq(List.of(b), List.of(AskLookups.before(w[0], w[1])))
                    && explained(m.group(5), figures(m.group(3), w), figures(m.group(3), b));
        });
        shape(
                "No expense is recorded" + AT + " " + WHEN
                        + ", so net income looks higher than it is if you spent any\\.",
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
                            && months.getLast().equals(TODAY.withDayOfMonth(1).minusMonths(1))
                            && is == (m.group(6) == null ? 1 : -1) * money(m.group(7))
                            && (m.group(8) == null
                                    ? is == was
                                    : Math.abs(is - was) == money(m.group(8))
                                            && m.group(9).equals(is > was ? "more" : "less")
                                            && was == (m.group(10) == null ? 1 : -1) * money(m.group(11)));
                });
        shape(
                "There are not enough full months to compare: BMS has held the whole loan book only since " + DAY
                        + "\\.",
                m -> now[0].completeSince.equals(day(m.group(1))));
        shape("The checks of Loans to watch found nothing unusual today\\.", m -> now[0].told.isEmpty());
        shape(
                M + " is (\\d+) days? late on \\{L:([0-9a-f-]{36})\\}\\.",
                m -> now[0].loans.stream()
                        .anyMatch(l -> l.id().toString().equals(m.group(3))
                                && days(l) == count(m.group(2))
                                && l.member().toString().equals(m.group(1))));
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
        long was = now[0].loans.stream()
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

    private static LocalDate maxDay(LocalDate d) {
        return d.isAfter(TODAY.minusDays(2)) ? TODAY : d;
    }

    /** Loans of a branch and an officer, running or not. */
    private List<Loan> part(String branch, String officer) {
        return now[0].loans.stream()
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

    private List<Loan> everOf(String member) {
        return now[0].loans.stream()
                .filter(l -> l.member().toString().equals(member))
                .toList();
    }

    private static LocalDate lastUnpaid(Loan l) {
        return l.lent().unpaid(TODAY).stream()
                .filter(u -> u.minor() > 0)
                .map(Unpaid::due)
                .max(Comparator.naturalOrder())
                .orElseThrow();
    }

    private static LocalDate lastDue(Loan l) {
        return l.lent().schedule().stream()
                .map(i -> i.dueDate())
                .max(Comparator.naturalOrder())
                .orElseThrow();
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

    private boolean anySide(String kind, String id, Predicate<List<Loan>> holds) {
        return kind.equals("B")
                ? holds.test(running(id, null))
                : holds.test(running(null, id))
                        || now[0].places.stream().anyMatch(p -> holds.test(running(p.toString(), id)));
    }

    private long out(LocalDate until) {
        var o = now[0].others;
        long investors =
                o.endedMinor() + (ChronoUnit.DAYS.between(TODAY, until) <= 7 ? o.next7Minor() : o.next30Minor());
        return investors
                + now[0].asked.stream()
                        .filter(a -> a.step().equals("approved"))
                        .mapToLong(a -> a.minor())
                        .sum();
    }

    private Figures figures(String branch, LocalDate[] w) {
        return now[0].figures(w[0], w[1], branch == null ? null : List.of(UUID.fromString(branch)));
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

    private void readAll(AskFound found) {
        for (Line l : found.lines()) {
            if (l.brief() != null) {
                // The short form leaves out who and when; every figure, share and day it keeps is one of the whole
                // sentence.
                String brief = l.brief().replaceAll("^The heaviest day is ", "");
                assertThat(FIGURES.matcher(brief)
                                .results()
                                .map(java.util.regex.MatchResult::group)
                                .toList())
                        .as(l.brief())
                        .allMatch(l.text()::contains);
            }
            if (l.rows().isEmpty()) {
                read(l.text());
            } else {
                rows(l);
            }
        }
    }

    /** A list: each row is true, no row stands twice, and the numbers of its heading are those of its rows. */
    private void rows(Line l) {
        assertThat(l.rows()).extracting(Row::text).doesNotHaveDuplicates();
        Matcher m = java.util.regex.Pattern.compile("^The (\\d+) (?!borrower)[^,]*, of (\\d+) .*")
                .matcher(l.text());
        if (m.matches()) {
            assertThat(count(m.group(1)))
                    .as(l.text())
                    .isEqualTo(l.rows().size())
                    .isLessThan(count(m.group(2)));
        }
        m = java.util.regex.Pattern.compile("^The (\\d+) borrowers?.*").matcher(l.text());
        if (m.matches()) {
            assertThat(count(m.group(1))).as(l.text()).isEqualTo(l.rows().size());
        }
        long before = Long.MAX_VALUE;
        for (Row r : l.rows()) {
            String t = r.text();
            Matcher late = java.util.regex.Pattern.compile("^" + M + ": " + U
                            + " late(?: on (\\d+) loans)?, (\\d+) days?(?: at most)?(?:\\. (?:No payment yet|Last paid on "
                            + DAY + "))?$")
                    .matcher(t);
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
            } else if (t.matches("^\\{[OB]:.*") || t.contains(" promised ")) {
                read(t);
            }
        }
    }

    private int everything(MadeUpLender b) {
        now[0] = b;
        AskLookups k = new AskLookups(b, b, b, p -> true, new AskCodes()::type);
        List<UUID> branches = new ArrayList<>(b.places);
        branches.addFirst(null);
        List<UUID> officers = new ArrayList<>(b.officers);
        officers.addFirst(null);
        List<AskFound> all = new ArrayList<>();
        for (UUID p : branches) {
            all.add(k.overview(args(null, p, null, null, null, null, null, null, null, null)));
            all.add(k.officers(args(null, p, null, null, null, null, null, null, null, null)));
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
        all.add(k.promises(Args.NONE));
        all.add(k.savings(Args.NONE));
        all.add(k.watched());
        for (Integer d : List.of(7, 30)) {
            all.add(k.cash(args(null, null, null, null, null, null, d, 5_000_000L, null, null)));
        }
        all.forEach(this::readAll);
        return all.stream().mapToInt(f -> f.lines().size()).sum();
    }

    @Test
    void frAia19_everySentenceIsTrueOfTheRecords() {
        int read = 0;
        for (String name : List.of("market", "tiny", "salary", "new")) {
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
        assertFalse("No loan is late: all 67 loans running have paid everything that fell due before today.");
        assertFalse("Everyone has paid.");
    }

    private void assertFalse(String text) {
        assertThat(org.assertj.core.api.Assertions.catchThrowable(() -> read(text)))
                .as(text)
                .isInstanceOf(AssertionError.class);
    }
}
