package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.lending.advisor.internal.MorningBrief.Brief;
import com.rincoltech.bms.lending.advisor.internal.MorningBrief.May;
import com.rincoltech.bms.lending.advisor.internal.MorningBrief.Point;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Asked;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Lent;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Unpaid;
import com.rincoltech.bms.lending.insights.internal.MorningSamples;
import com.rincoltech.bms.lending.insights.internal.RandomBooks;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * The morning brief (issue #1377, ADR-215). Every sentence is read back against the raw instalments and payments of 20,000
 * made-up businesses, by loops of its own: a sentence whose shape is not listed here, or that is not true of the book, fails.
 */
class MorningBriefTest {

    static final May ALL = new May(true);
    static final String AMOUNT = "UGX ([0-9,]+)";
    static final String DAY = "(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day (\\d+ [A-Z][a-z]+)";
    static final String DATE = "(\\d+ [A-Z][a-z]+(?: \\d{4})?)";
    static final String WHO = "(Test Borrower \\d+|[Ll]oan LN\\d{6})";

    // ---- The book, counted again
    // -------------------------------------------------------------------------------------

    /** One loan as the reader of a sentence would check it. */
    record Row(String who, long owed, long late, int days, long today, long coming, LocalDate last) {}

    static List<Row> rows(MadeUpBook b, boolean names) {
        List<Row> out = new ArrayList<>();
        for (int n = 0; n < b.loans.size(); n++) {
            Lent l = b.loans.get(n);
            long owed = 0;
            long late = 0;
            long today = 0;
            long coming = 0;
            int days = 0;
            LocalDate last = null;
            for (Unpaid u : l.unpaid(b.today)) {
                if (u.minor() == 0) {
                    continue;
                }
                long ahead = ChronoUnit.DAYS.between(b.today, u.due());
                owed += u.minor();
                late += ahead < 0 ? u.minor() : 0;
                days = Math.max(days, (int) -ahead);
                today += ahead == 0 ? u.minor() : 0;
                coming += ahead > 0 && ahead <= 7 ? u.minor() : 0;
                last = u.due();
            }
            if (owed > 0) {
                out.add(new Row(
                        names ? MadeUpBook.borrower(l.borrower()) : "loan LN%06d".formatted(n + 1),
                        owed,
                        late,
                        days,
                        today,
                        coming,
                        last));
            }
        }
        return out;
    }

    static long total(List<Row> rows, java.util.function.ToLongFunction<Row> of) {
        return rows.stream().mapToLong(of).sum();
    }

    static List<Row> where(List<Row> rows, Predicate<Row> p) {
        return rows.stream().filter(p).toList();
    }

    // ---- Every shape of sentence and what makes it true
    // ----------------------------------------------------------------

    static final class Reader {
        final MadeUpBook b;
        final List<Row> rows;
        final List<Row> late;
        final List<Row> old;
        final boolean kept;
        final List<Row> due;
        final String text;
        int read;

        Reader(MadeUpBook b, boolean names, String text) {
            this.b = b;
            this.rows = rows(b, names);
            // Old debts on which nothing changed are left out but on a Monday.
            this.old = where(rows, r -> r.days() > 90);
            this.kept = !old.isEmpty() && !b.oldDebtsChanged() && b.today.getDayOfWeek() != java.time.DayOfWeek.MONDAY;
            this.late = where(rows, r -> r.late() > 0 && !(kept && r.days() > 90));
            this.due = where(rows, r -> r.today() > 0);
            this.text = text;
        }

        interface Truth {
            boolean of(Matcher m);
        }

        void is(String shape, Truth truth) {
            Matcher m = Pattern.compile(shape).matcher(text);
            if (m.matches()) {
                read++;
                assertThat(truth.of(m)).as("%s in %s", text, b.name).isTrue();
            }
        }

        long n(Matcher m, int g) {
            return Long.parseLong(m.group(g).replace(",", ""));
        }

        String who(Matcher m, int g) {
            return m.group(g).replace("Loan ", "loan ");
        }

        boolean on(Matcher m, int g, LocalDate d) {
            String year = ChronoUnit.DAYS.between(d, b.today) >= 300 ? " yyyy" : "";
            return m.group(g)
                    .equals(DateTimeFormatter.ofPattern("d MMMM" + year, Locale.ENGLISH)
                            .format(d));
        }

        boolean one(Predicate<Row> p) {
            return where(rows, p).size() == 1;
        }

        List<Asked> asked(String step) {
            return b.at(step);
        }

        String called(Asked a, boolean names) {
            return names
                    ? MadeUpBook.borrower(a.borrower())
                    : "loan LN%06d".formatted(b.loans.size() + b.asked.indexOf(a) + 1);
        }

        long comingIn() {
            return total(rows, Row::today) + total(rows, Row::coming);
        }

        TreeMap<LocalDate, Long> comingDays() {
            TreeMap<LocalDate, Long> days = new TreeMap<>();
            for (Lent l : b.loans) {
                for (Unpaid u : l.unpaid(b.today)) {
                    if (u.minor() > 0 && u.due().isAfter(b.today) && !u.due().isAfter(b.today.plusDays(7))) {
                        days.merge(u.due(), u.minor(), Long::sum);
                    }
                }
            }
            return days;
        }
    }

    static void happening(MadeUpBook b, boolean names, Point p) {
        for (String text : p.happening().split("(?<=\\.) ")) {
            Reader r = new Reader(b, names, text);
            r.is(
                    AMOUNT + " is due today from " + WHO + " and is not paid yet\\.",
                    m -> r.due.size() == 1
                            && r.due.getFirst().today() == r.n(m, 1)
                            && r.due.getFirst().who().equals(m.group(2)));
            r.is(
                    AMOUNT + " is due today on (\\d+) loans and is not paid yet\\.",
                    m -> r.due.size() == r.n(m, 2) && r.n(m, 2) > 1 && total(r.due, Row::today) == r.n(m, 1));
            r.is(
                    WHO + " is (\\d+) days? late with " + AMOUNT + "\\.",
                    m -> r.late.size() == 1
                            && r.late.getFirst().who().equals(r.who(m, 1))
                            && r.late.getFirst().days() == r.n(m, 2)
                            && r.late.getFirst().late() == r.n(m, 3));
            r.is(
                    AMOUNT + " is late on (\\d+) loans(?:, besides (\\d+) more than 90 days late)?\\.",
                    m -> r.late.size() == r.n(m, 2)
                            && r.n(m, 2) > 1
                            && total(r.late, Row::late) == r.n(m, 1)
                            && r.kept == (m.group(3) != null)
                            && (!r.kept || r.old.size() == r.n(m, 3)));
            r.is(
                    "An investment worth " + AMOUNT + " ended on " + DATE + " and is not paid back yet\\.",
                    m -> b.ended.size() == 1
                            && b.ended.getFirst().minor() == r.n(m, 1)
                            && r.on(m, 2, b.ended.getFirst().on()));
            r.is(
                    "(\\d+) investments worth " + AMOUNT + " in all have ended and are not paid back yet\\.",
                    m -> b.ended.size() == r.n(m, 1) && owedToInvestors(b) == r.n(m, 2));
            r.is(
                    AMOUNT + " is late, on (both|all (\\d+)) loans running\\.",
                    m -> r.late.size() == (m.group(3) == null ? 2 : r.n(m, 3))
                            && r.rows.size() == r.late.size()
                            && total(r.late, Row::late) == r.n(m, 1));
            r.is(WHO + "(?:'s loan)? of " + AMOUNT + " is approved but not paid out\\.", m -> {
                List<Asked> a = r.asked("approved");
                return a.size() == 1
                        && r.called(a.getFirst(), names).equals(r.who(m, 1))
                        && a.getFirst().minor() == r.n(m, 2);
            });
            r.is(
                    "(\\d+) approved loans, " + AMOUNT + " in all, are not paid out yet\\.",
                    m -> r.asked("approved").size() == r.n(m, 1)
                            && r.asked("approved").stream()
                                            .mapToLong(Asked::minor)
                                            .sum()
                                    == r.n(m, 2));
            r.is(
                    "Investments worth " + AMOUNT + "( also)? end by " + DATE + ", to pay back or renew\\.",
                    m -> b.investorsMinor == r.n(m, 1)
                            && (m.group(2) != null) == !r.asked("approved").isEmpty()
                            && r.on(m, 3, b.today.plusDays(7)));
            r.is(
                    "(?:Loan application (LN\\d+) for|(Test Borrower \\d+)'s application for) " + AMOUNT
                            + " is waiting (for a decision|to be appraised)\\.",
                    m -> {
                        List<Asked> a = r.asked(m.group(4).equals("for a decision") ? "appraised" : "submitted");
                        String who = m.group(1) == null ? m.group(2) : "loan " + m.group(1);
                        return a.size() == 1
                                && r.called(a.getFirst(), names).equals(who)
                                && a.getFirst().minor() == r.n(m, 3)
                                && (m.group(4).equals("for a decision")
                                        || r.asked("appraised").isEmpty());
                    });
            r.is(
                    "(\\d+) loan applications, " + AMOUNT + " in all, are waiting (for a decision|to be appraised)\\.",
                    m -> {
                        List<Asked> a = r.asked(m.group(3).equals("for a decision") ? "appraised" : "submitted");
                        return a.size() == r.n(m, 1)
                                && a.stream().mapToLong(Asked::minor).sum() == r.n(m, 2);
                    });
            r.is(
                    WHO + "(?:'s loan)? ends on " + DAY + " with " + AMOUNT + " still to pay\\.",
                    m -> r.rows.stream()
                            .anyMatch(x -> x.who().equals(r.who(m, 1))
                                    && x.owed() == r.n(m, 3)
                                    && r.on(m, 2, x.last())
                                    && x.late() == 0
                                    && x.last().isAfter(b.today)));
            r.is(
                    AMOUNT + " is due in the next 7 days on (\\d+) loans\\.",
                    m -> total(r.rows, Row::coming) == r.n(m, 1)
                            && where(r.rows, x -> x.coming() > 0).size() == r.n(m, 2));
            assertThat(r.read).as("the shape of: %s", text).isEqualTo(1);
        }
    }

    static long owedToInvestors(MadeUpBook b) {
        return b.ended.stream().mapToLong(MadeUpBook.Ended::minor).sum();
    }

    /** What came in last month from the first to the same day of the month as yesterday. */
    static long sameDaysBefore(MadeUpBook b, String month) {
        LocalDate to = b.today.minusDays(1);
        LocalDate first = b.today.withDayOfMonth(1).minusMonths(1);
        assertThat(DateTimeFormatter.ofPattern("MMMM", Locale.ENGLISH).format(first))
                .isEqualTo(month);
        assertThat(b.heldSince(first)).isTrue();
        assertThat(first.lengthOfMonth()).isGreaterThanOrEqualTo(to.getDayOfMonth());
        return b.moneyIn(first, first.withDayOfMonth(to.getDayOfMonth()));
    }

    static void why(MadeUpBook b, boolean names, Point p) {
        for (String text : p.why().split("(?<=\\.) ")) {
            why(b, names, p, text);
        }
    }

    static void why(MadeUpBook b, boolean names, Point p, String text) {
        Reader r = new Reader(b, names, text);
        r.is(
                "If it is not paid today, the loan is late tomorrow\\.",
                m -> r.due.size() == 1 && r.due.getFirst().late() == 0);
        r.is(
                "This loan is already late with an earlier payment\\.",
                m -> r.due.size() == 1 && r.due.getFirst().late() > 0);
        r.is(
                "Any loan not paid today is late tomorrow\\.",
                m -> where(r.due, x -> x.late() > 0).isEmpty());
        r.is(
                "(All|\\d+) of them (?:are|is) already late with an earlier payment\\.",
                m -> where(r.due, x -> x.late() > 0).size()
                        == (m.group(1).equals("All") ? r.due.size() : Integer.parseInt(m.group(1))));
        r.is(
                "Another " + AMOUNT + " is due today and is not paid yet\\.",
                m -> r.late.size() == 1
                        && r.late.equals(r.due)
                        && r.due.getFirst().today() == r.n(m, 1));
        r.is(
                "Nothing changed on the (?:loan|(\\d+) loans) more than 90 days late\\.",
                m -> r.kept && r.old.size() == (m.group(1) == null ? 1 : r.n(m, 1)));
        r.is(
                "The payment was due yesterday\\.",
                m -> r.late.size() == 1 && r.late.getFirst().days() == 1);
        r.is(
                "It passes 30 days late within a week if nothing is paid\\.",
                m -> r.late.size() == 1
                        && r.late.getFirst().days() <= 30
                        && r.late.getFirst().days() + 7 > 30);
        r.is(
                "The oldest unpaid payment was due on " + DATE + "\\.",
                m -> r.late.size() == 1
                        && r.on(m, 1, b.today.minusDays(r.late.getFirst().days())));
        r.is(
                AMOUNT + " of it is (?:on|with) " + WHO + ", (\\d+) days? late\\.",
                m -> r.late.stream()
                                .anyMatch(x ->
                                        x.who().equals(m.group(2)) && x.late() == r.n(m, 1) && x.days() == r.n(m, 3))
                        && r.n(m, 1) * 2 > total(r.late, Row::late));
        r.is(
                "(All|\\d+) of them fell behind yesterday\\.",
                m -> where(r.late, x -> x.days() == 1).size()
                        == (m.group(1).startsWith("All") ? r.late.size() : Integer.parseInt(m.group(1))));
        r.is(
                "(All|\\d+) of them pass(?:es)? 30 days late within a week if nothing is paid\\.",
                m -> where(r.late, x -> x.days() <= 30 && x.days() + 7 > 30).size()
                        == (m.group(1).equals("All") ? r.late.size() : Integer.parseInt(m.group(1))));
        r.is(AMOUNT + " of it is on (\\d+) loans? that (?:is|are) more than 90 days late\\.", m -> {
            List<Row> old = where(r.late, x -> x.days() > 90);
            return old.size() == r.n(m, 2) && total(old, Row::late) == r.n(m, 1);
        });
        r.is(
                "That is up from " + AMOUNT + " on " + DATE + "\\.",
                m -> b.heldSince(b.today.minusMonths(1))
                        && r.on(m, 2, b.today.minusMonths(1))
                        && b.lateOn(b.today.minusMonths(1)) == r.n(m, 1)
                        && r.n(m, 1) < total(r.late, Row::late));
        r.is(
                "The longest has been late for (\\d+) days?\\.",
                m -> r.late.stream().mapToInt(Row::days).max().orElse(0) == r.n(m, 1));
        r.is(
                "Nothing falls due from borrowers by " + DATE + "\\.",
                m -> r.on(m, 1, b.today.plusDays(7)) && r.comingIn() == 0);
        r.is("(Only )?" + AMOUNT + " falls due from borrowers by " + DATE + "\\.", m -> {
            long out = b.investorsMinor
                    + owedToInvestors(b)
                    + r.asked("approved").stream().mapToLong(Asked::minor).sum();
            return r.on(m, 3, b.today.plusDays(7))
                    && r.comingIn() == r.n(m, 2)
                    && (m.group(1) != null) == (r.comingIn() < out);
        });
        r.is("(?:It was|The first was) sent in (today|yesterday|(\\d+) days ago, on " + DATE + ")\\.", m -> {
            List<Asked> a = r.asked("appraised").isEmpty() ? r.asked("submitted") : r.asked("appraised");
            LocalDate first = a.getFirst().sentOn();
            long days = ChronoUnit.DAYS.between(first, b.today);
            return switch (m.group(1)) {
                case "today" -> days == 0;
                case "yesterday" -> days == 1;
                default -> days == r.n(m, 2) && r.on(m, 3, first);
            };
        });
        r.is(
                "The borrowers? cannot be paid before that\\.",
                m -> r.asked("appraised").isEmpty()
                        ? r.asked("submitted").getFirst().sentOn() == null
                        : r.asked("appraised").getFirst().sentOn() == null
                                && r.asked("submitted").isEmpty());
        r.is(
                "(\\d+) more waits? to be appraised, " + AMOUNT + "(?: in all)?\\.",
                m -> !r.asked("appraised").isEmpty()
                        && r.asked("submitted").size() == r.n(m, 1)
                        && r.asked("submitted").stream().mapToLong(Asked::minor).sum() == r.n(m, 2));
        r.is(
                "The investor can ask for it from today\\.",
                m -> b.ended.getFirst().on().equals(b.today));
        r.is(
                "The investor has waited (\\d+) days?\\.",
                m -> b.ended.size() == 1
                        && b.ended.getFirst().on().plusDays(r.n(m, 1)).equals(b.today));
        r.is(
                "The first ended on " + DATE + "\\.",
                m -> b.ended.size() > 1
                        && r.on(
                                m,
                                1,
                                b.ended.stream()
                                        .map(MadeUpBook.Ended::on)
                                        .min(LocalDate::compareTo)
                                        .orElseThrow()));
        r.is("That is (almost )?everything borrowers owe\\.", m -> {
            long all = total(r.rows, Row::owed);
            return r.rows.stream()
                    .filter(x -> p.happening().contains(Money.display(x.owed(), "UGX")))
                    .anyMatch(
                            x -> m.group(1) == null ? x.owed() == all : x.owed() < all && x.owed() * 1000 >= all * 995);
        });
        r.is("It is the only loan running\\.", m -> r.rows.size() == 1);
        r.is(
                "That is (\\d+)% of everything borrowers owe\\.",
                m -> r.rows.stream()
                        .anyMatch(x -> Math.abs(100.0 * x.owed() / total(r.rows, Row::owed) - r.n(m, 1)) <= 0.5
                                && r.n(m, 1) < 100
                                && p.happening().contains(Money.display(x.owed(), "UGX"))));
        r.is(
                "All of it is due on " + DAY + "\\.",
                m -> r.comingDays().size() == 1 && r.on(m, 1, r.comingDays().firstKey()));
        r.is("The biggest day is " + DAY + ", with " + AMOUNT + "\\.", m -> {
            Map<LocalDate, Long> days = r.comingDays();
            return days.entrySet().stream()
                    .filter(e -> e.getValue() >= r.n(m, 2))
                    .map(e -> r.on(m, 1, e.getKey()) && e.getValue() == r.n(m, 2))
                    .toList()
                    .equals(List.of(true));
        });
        r.is(
                "The first payments, " + AMOUNT + ", are due on " + DAY + "\\.",
                m -> r.on(m, 2, r.comingDays().firstKey())
                        && r.comingDays().firstEntry().getValue() == r.n(m, 1));
        r.is(
                "Borrowers paid nothing from 1 to " + DATE + ", after " + AMOUNT
                        + " in the same days of ([A-Z][a-z]+)\\.",
                m -> r.on(m, 1, b.today.minusDays(1))
                        && b.moneyIn(b.today.withDayOfMonth(1), b.today.minusDays(1)) == 0
                        && sameDaysBefore(b, m.group(3)) == r.n(m, 2));
        r.is(
                "Borrowers paid " + AMOUNT + " from 1 to " + DATE + ", down from " + AMOUNT
                        + " in the same days of ([A-Z][a-z]+)\\.",
                m -> r.on(m, 2, b.today.minusDays(1))
                        && b.moneyIn(b.today.withDayOfMonth(1), b.today.minusDays(1)) == r.n(m, 1)
                        && sameDaysBefore(b, m.group(4)) == r.n(m, 3)
                        && r.n(m, 1) < r.n(m, 3));
        assertThat(r.read).as("the shape of: %s", text).isEqualTo(1);
    }

    static void quiet(MadeUpBook b, String line) {
        List<Row> rows = rows(b, true);
        assertThat(b.asked).as(line).isEmpty();
        assertThat(b.investorsMinor).as(line).isZero();
        if (line.equals("No loan is running and no application is waiting.")) {
            assertThat(rows).isEmpty();
            return;
        }
        assertThat(b.ended).as(line).isEmpty();
        long old = where(rows, x -> x.days() > 90).size();
        String start = old == 0
                ? "Nothing needs you today: no payment is late or due. "
                : "Nothing new needs you today: no payment is due, and nothing changed on the "
                        + (old == 1 ? "loan" : old + " loans") + " more than 90 days late. ";
        assertThat(line).startsWith(start);
        assertThat(total(rows, Row::today)).as(line).isZero();
        assertThat(where(rows, x -> x.late() > 0)).as(line).hasSize((int) old);
        assertThat(old > 0 && b.oldDebtsChanged()).as(line).isFalse();
        Reader r = new Reader(b, true, line.substring(start.length()));
        r.is("Nothing is due in the next 7 days either\\.", m -> r.comingDays().isEmpty());
        r.is(
                "Next is " + AMOUNT + " on " + DAY + "\\.",
                m -> r.on(m, 2, r.comingDays().firstKey())
                        && r.comingDays().firstEntry().getValue() == r.n(m, 1));
        r.is(
                "Borrowers paid " + AMOUNT + " from 1 to " + DATE + ", up from " + AMOUNT
                        + " in the same days of ([A-Z][a-z]+)\\.",
                m -> r.on(m, 2, b.today.minusDays(1))
                        && b.moneyIn(b.today.withDayOfMonth(1), b.today.minusDays(1)) == r.n(m, 1)
                        && sameDaysBefore(b, m.group(4)) == r.n(m, 3)
                        && r.n(m, 1) > r.n(m, 3));
        assertThat(r.read).as("the shape of: %s", line).isEqualTo(1);
    }

    // ---- The tests
    // -----------------------------------------------------------------------------------------------------

    @Test
    void everySentenceIsTrueOfTwentyThousandMadeUpBusinesses() {
        TreeMap<String, Integer> told = new TreeMap<>();
        int quiet = 0;
        int quietOnOldDebts = 0;
        int saidUnder = 0;
        for (long seed = 0; seed < 20_000; seed++) {
            MadeUpBook b = RandomBooks.of(seed);
            boolean names = seed % 3 != 0;
            // Every point that may be told, not only the three that are.
            for (Point p : MorningBrief.candidates(b.morning(names), ALL)) {
                happening(b, names, p);
                why(b, names, p);
                told.merge(p.code(), 1, Integer::sum);
            }
            Brief brief = MorningBrief.of(b.morning(names), ALL);
            assertThat(brief.points()).hasSizeLessThanOrEqualTo(MorningBrief.MOST);
            assertThat(brief.quiet() == null).isEqualTo(!brief.points().isEmpty());
            besides(b, brief);
            saidUnder += brief.besides() == null ? 0 : 1;
            if (brief.quiet() != null) {
                quiet(b, brief.quiet());
                quietOnOldDebts += brief.quiet().contains("more than 90 days") ? 1 : 0;
                quiet++;
            }
        }
        assertThat(quiet).as("quiet days").isGreaterThan(100);
        assertThat(saidUnder).as("old debts said under the points").isGreaterThan(20);
        assertThat(quietOnOldDebts).as("quiet days beside old debts").isGreaterThan(5);
        assertThat(told.keySet())
                .containsExactlyInAnyOrder(
                        "due_today", "late", "investors_owed", "money_out", "decide", "ending", "coming");
        assertThat(told.values()).as("%s", told).allMatch(n -> n > 100);
    }

    /** The words of the page, not of a report; and nobody is named without a name being given. */
    @Test
    void theWordsAreAnOwnersWords() {
        TreeSet<String> words = new TreeSet<>();
        for (long seed = 0; seed < 5_000; seed++) {
            Brief brief = MorningBrief.of(RandomBooks.of(seed).morning(false), ALL);
            for (Point p : brief.points()) {
                String all = p.happening() + " " + p.why() + " " + p.action();
                assertThat(all)
                        .doesNotContain("Test Borrower")
                        .doesNotContain("null")
                        .doesNotContain("  ");
                for (String w : all.split("[^A-Za-z]+")) {
                    words.add(w.toLowerCase(Locale.ENGLISH));
                }
            }
        }
        assertThat(words)
                .doesNotContain(
                        "par", "arrears", "pipeline", "concentration", "priority", "portfolio", "rate", "exposure");
    }

    @Test
    void theTenSamplesReadAsInThePullRequest() {
        List<String> read = new ArrayList<>();
        for (MadeUpBook b : MorningSamples.all()) {
            read.add(told(b.name, MorningBrief.of(b.morning(true), ALL)));
        }
        assertThat(read).containsExactlyElementsOf(MorningSampleTexts.ALL);
    }

    static String told(String name, Brief brief) {
        StringBuilder out = new StringBuilder(name);
        if (brief.quiet() != null) {
            out.append("\n").append(brief.quiet());
        }
        for (Point p : brief.points()) {
            out.append("\n")
                    .append(p.happening())
                    .append(" ")
                    .append(p.why())
                    .append(" [")
                    .append(p.action())
                    .append("]");
        }
        return out.toString();
    }

    /** What a person may not open is no link of theirs, and a person who may not decide is not told to. */
    @Test
    void anActionNeverLeadsToAClosedDoor() {
        May nothing = new May(false);
        for (long seed = 0; seed < 5_000; seed++) {
            for (Point p : MorningBrief.candidates(RandomBooks.of(seed).morning(false), nothing)) {
                assertThat(p.link() == null ? "none" : p.link().screen()).isIn("none", "rows");
                assertThat(p.action()).doesNotStartWith("Decide on");
            }
        }
    }

    /** Late money of a hundredth or more of what is owed is told, before any application; ended investments before new ones. */
    @Test
    void lateMoneyIsAlwaysHeardAndMoneyAlreadyOwedComesBeforeMoneySoonOwed() {
        for (long seed = 0; seed < 20_000; seed++) {
            MadeUpBook b = RandomBooks.of(seed);
            List<Row> rows = rows(b, true);
            Reader r = new Reader(b, true, "");
            List<String> told = MorningBrief.of(b.morning(true), ALL).points().stream()
                    .map(Point::code)
                    .toList();
            if (!r.late.isEmpty() && total(r.late, Row::late) * 100 >= total(rows, Row::owed)) {
                assertThat(told).as(b.name).contains("late");
                if (told.contains("decide")) {
                    assertThat(told.indexOf("late")).as(b.name).isLessThan(told.indexOf("decide"));
                }
            }
            if (told.contains("money_out") && !b.ended.isEmpty()) {
                assertThat(told.subList(0, told.indexOf("money_out")))
                        .as(b.name)
                        .contains("investors_owed");
            }
        }
    }

    /** The step opens the very application it names, and nobody is told to decide on their own. */
    @Test
    void decidingOpensTheApplicationItSpeaksOf() {
        LocalDate today = MorningSamples.TODAY;
        MadeUpBook b = new MadeUpBook("Applications", today);
        b.asked.add(new Asked(1, "appraised", 400_000, today.minusDays(6), true));
        b.asked.add(new Asked(2, "appraised", 300_000, today.minusDays(2), false));
        b.asked.add(new Asked(3, "submitted", 9_000_000, today.minusDays(20), false));
        Point p = MorningBrief.of(b.morning(true), ALL).points().getFirst();
        assertThat(p.why())
                .isEqualTo(
                        "The first was sent in 6 days ago, on 16 December. 1 more waits to be appraised, UGX 9,000,000.");
        assertThat(p.action()).isEqualTo("Decide on Test Borrower 02's application");
        assertThat(p.link().loanId())
                .isEqualTo(b.morning(true).appraised().decidable().id());

        b.asked.remove(1);
        p = MorningBrief.of(b.morning(true), ALL).points().getFirst();
        assertThat(p.action()).isEqualTo("Ask for a decision");

        b.asked.set(0, new Asked(1, "appraised", 400_000, null, false));
        b.asked.set(1, new Asked(3, "appraised", 100_000, null, false));
        p = MorningBrief.of(b.morning(true), ALL).points().getFirst();
        assertThat(p.why()).isEqualTo("The borrowers cannot be paid before that.");
        assertThat(p.action()).isEqualTo("Decide on the first one");
        assertThat(p.link().screen()).isEqualTo("loan");
    }

    /** Old debts left out today that are a tenth or more of what is owed are said somewhere, with their number and money. */
    static void besides(MadeUpBook b, Brief brief) {
        List<Row> rows = rows(b, true);
        List<Row> old = where(rows, x -> x.days() > 90);
        long minor = total(old, Row::late);
        boolean leftOut = !old.isEmpty() && new Reader(b, true, "").kept;
        boolean late = brief.points().stream().anyMatch(p -> p.code().equals("late"));
        if (!leftOut || late || brief.points().isEmpty() || minor * 10 < total(rows, Row::owed)) {
            assertThat(brief.besides()).as(b.name).isNull();
            return;
        }
        assertThat(brief.besides())
                .as(b.name)
                .isEqualTo("Nothing changed on the " + (old.size() == 1 ? "loan" : old.size() + " loans")
                        + " more than 90 days late, " + Money.display(minor, "UGX")
                        + (old.size() == 1 ? "." : " in all."));
    }

    /** The review's case: 50,000 paid on the day another 50,000 fell late leaves the same amount late, and is a change. */
    @Test
    void aPaymentOnAnOldDebtIsAChangeThoughTheAmountLateIsTheSame() {
        LocalDate today = MorningSamples.TODAY;
        // 26 weekly instalments of 50,000, due on Mondays; today is Tuesday.
        Lent loan = MadeUpBook.loan(
                1,
                1_300_000,
                0,
                com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern.WEEKLY,
                26,
                today.minusDays(127));
        MadeUpBook unpaid = new MadeUpBook("Nothing paid", today).lent(loan);
        MadeUpBook paid = new MadeUpBook("Paid yesterday", today).lent(loan.and(today.minusDays(1), 50_000));
        assertThat(paid.late(paid.loans.getFirst(), today)[0])
                .isEqualTo(paid.late(paid.loans.getFirst(), today.minusDays(2))[0]);

        assertThat(paid.morning(true).oldLateChanged()).isTrue();
        assertThat(MorningBrief.of(paid.morning(true), ALL).points().getFirst().code())
                .isEqualTo("late");
        assertThat(unpaid.morning(true).oldLateChanged())
                .as("an instalment missed yesterday")
                .isTrue();
        // On a day with neither, nothing changed.
        MadeUpBook thursday = new MadeUpBook("Nothing new", today.plusDays(2)).lent(loan);
        assertThat(MorningBrief.of(thursday.morning(true), ALL).quiet())
                .contains("nothing changed on the loan more than 90 days late");
    }
}
