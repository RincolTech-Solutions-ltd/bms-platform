package com.rincoltech.bms.lending.advisor.internal;

import static com.rincoltech.bms.lending.advisor.internal.AskFound.token;

import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Builder;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Link;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Row;
import com.rincoltech.bms.lending.insights.LendingPerformance;
import com.rincoltech.bms.lending.insights.LendingPerformance.Figures;
import com.rincoltech.bms.lending.insights.LendingPerformance.MonthFigures;
import com.rincoltech.bms.lending.insights.LendingPerformance.PeriodFacts;
import com.rincoltech.bms.lending.insights.LoanRecords;
import com.rincoltech.bms.lending.insights.LoanRecords.Asked;
import com.rincoltech.bms.lending.insights.LoanRecords.Closed;
import com.rincoltech.bms.lending.insights.LoanRecords.Due;
import com.rincoltech.bms.lending.insights.LoanRecords.Lent;
import com.rincoltech.bms.lending.insights.LoanRecords.Others;
import com.rincoltech.bms.lending.insights.LoanRecords.Paid;
import com.rincoltech.bms.lending.insights.LoanRecords.Promise;
import com.rincoltech.bms.lending.insights.LoanRecords.Reach;
import com.rincoltech.bms.lending.insights.LoanRecords.Running;
import com.rincoltech.bms.lending.insights.LoanRecords.Story;
import com.rincoltech.bms.lending.watch.LoanWatchFindings;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.ToLongFunction;
import java.util.stream.Collectors;

/**
 * The assistant's lookups (issue #1393, ADR-216): thin, read-only wrappers over the lending services, run as the signed-in person.
 * Each reads, counts, ranks and compares here and answers with whole sentences, so nothing a model says is ever a figure, a
 * name, a direction or a cause of its own.
 *
 * <p>Rules every sentence keeps, which {@code AskLookupsTest} reads back against made-up businesses:
 *
 * <ul>
 *   <li>It is true by itself, whichever others stand round it: it names its days, its branch and its person.
 *   <li>"All", "none", "the most" and "the only" are said only of what was counted, and a tie is told as a tie.
 *   <li>Two periods are compared only when they are equally long and BMS held the whole book for both.
 *   <li>A list says how many there are when it does not show them all.
 *   <li>What is owed is principal, interest and fees; penalties are not in it, which the screen says under every answer.
 * </ul>
 */
final class AskLookups {

    static final int ROWS = 5;
    static final int MOST_ROWS = 10;
    static final int VERY_LATE = 90;

    /** Loan officers with fewer running loans are not set against others: one borrower would decide it. */
    static final int FAIR_LOANS = LendingPerformance.MIN_LOANS;

    /** What a lookup may be asked; what it does not use is ignored. */
    record Args(
            String when,
            LocalDate from,
            LocalDate to,
            UUID branch,
            UUID officer,
            UUID member,
            String order,
            Integer limit,
            Integer days,
            Long amount,
            String measure,
            Integer months) {

        static final Args NONE = new Args(null, null, null, null, null, null, null, null, null, null, null, null);

        int rows() {
            return limit == null ? ROWS : Math.clamp(limit, 1, MOST_ROWS);
        }
    }

    /** The lookup was asked something it cannot do; the text goes back to the model, never to the screen. */
    static final class Unusable extends RuntimeException {
        Unusable(String message) {
            super(message);
        }
    }

    private final LoanRecords records;
    private final LendingPerformance performance;
    private final LoanWatchFindings watch;
    private final Predicate<String> holds;
    private final Function<String, String> typed;
    private final Reach reach;
    private final LocalDate today;

    /**
     * @param holds whether the person holds a permission somewhere
     * @param typed the token of a word the business typed ({@link AskCodes#type})
     */
    AskLookups(
            LoanRecords records,
            LendingPerformance performance,
            LoanWatchFindings watch,
            Predicate<String> holds,
            Function<String, String> typed) {
        this.records = records;
        this.performance = performance;
        this.watch = watch;
        this.holds = holds;
        this.typed = typed;
        this.reach = records.reach();
        this.today = reach.today();
    }

    Reach reach() {
        return reach;
    }

    // ---- Words ------------------------------------------------------------------------------------------------------

    private String money(long minor) {
        return Money.display(minor, reach.currency());
    }

    private static String n(long n, String one, String many) {
        return n == 1 ? "1 " + one : String.format(Locale.ROOT, "%,d %s", n, many);
    }

    private static String loans(long n) {
        return n(n, "loan", "loans");
    }

    private static String days(long n) {
        return n(n, "day", "days");
    }

    private String day(LocalDate d) {
        return AskWhen.day(d, today);
    }

    /** A share as a whole percentage; one that is not nothing never reads 0%, nor one short of the whole 100%. */
    static String share(long part, long whole) {
        if (part <= 0) {
            return "0%";
        }
        if (part >= whole) {
            return "100%";
        }
        long p = Math.round(part * 100.0 / whole);
        return p == 0 ? "less than 1%" : p == 100 ? "more than 99%" : p + "%";
    }

    private static String member(UUID id) {
        return token('M', id);
    }

    private String at(Args a) {
        String branch = a.branch() == null ? "" : " at " + token('B', a.branch());
        return a.officer() == null ? branch : branch + " with " + token('O', a.officer());
    }

    /** {@code A}, {@code A and B}, {@code A, B and C}. */
    private static String list(List<String> parts) {
        return parts.size() == 1
                ? parts.getFirst()
                : String.join(", ", parts.subList(0, parts.size() - 1)) + " and " + parts.getLast();
    }

    /** How a list says what it leaves out. */
    private static String top(int shown, int all, String of, String what) {
        return shown < all
                ? "The " + shown + " " + what + ", of " + of + ":"
                : "The " + of + ", those " + what + " first:";
    }

    private boolean comparable(LocalDate firstDay) {
        return reach.completeSince() != null && !reach.completeSince().isAfter(firstDay);
    }

    private List<Running> running(Args a) {
        return records.running(a.branch()).stream()
                .filter(l -> a.officer() == null || a.officer().equals(l.officerId()))
                .toList();
    }

    private AskWhen past(Args a, String usual) {
        AskWhen w = AskWhen.past(a.when() == null && a.from() == null ? usual : a.when(), a.from(), a.to(), today);
        if (w == null) {
            throw new Unusable("Those days cannot be read or have not begun. For days ahead use payments_due.");
        }
        if (ChronoUnit.DAYS.between(w.from(), w.to()) >= LoanRecords.MAX_DAYS) {
            throw new Unusable("Choose two years or less.");
        }
        return w;
    }

    /** The equally long days {@link LendingPerformance} sets a period against; the same rule, so two answers never differ. */
    static LocalDate[] before(LocalDate from, LocalDate to) {
        boolean oneMonth = from.getMonth() == to.getMonth() && from.getYear() == to.getYear();
        LocalDate monthEnd = to.withDayOfMonth(to.lengthOfMonth());
        if (from.getDayOfMonth() == 1 && oneMonth) {
            LocalDate start = from.minusMonths(1);
            LocalDate last = start.withDayOfMonth(start.lengthOfMonth());
            LocalDate end = to.equals(monthEnd) ? last : start.plusDays(ChronoUnit.DAYS.between(from, to));
            return new LocalDate[] {start, end.isAfter(last) ? last : end};
        }
        if (from.getDayOfYear() == 1 && from.getYear() == to.getYear()) {
            return new LocalDate[] {from.minusYears(1), to.minusYears(1)};
        }
        long d = ChronoUnit.DAYS.between(from, to) + 1;
        return new LocalDate[] {from.minusDays(d), from.minusDays(1)};
    }

    // ---- People: one borrower may have several loans ----------------------------------------------------------------

    /** What one member has over several rows, with the loan that weighs most to open. */
    private static final class Person {
        final UUID id;
        long minor;
        int loans;
        int days;
        LocalDate lastPaid;
        UUID loan;
        long loanMinor = -1;

        Person(UUID id) {
            this.id = id;
        }

        void add(UUID loanId, long amount) {
            minor += amount;
            loans++;
            if (amount > loanMinor) {
                loanMinor = amount;
                loan = loanId;
            }
        }

        String on() {
            return loans > 1 ? " on " + loans + " loans" : "";
        }
    }

    private static final Comparator<Person> LARGEST =
            Comparator.comparingLong((Person p) -> p.minor).reversed().thenComparing(p -> p.id.toString());

    private static List<Person> people(List<Running> loans, ToLongFunction<Running> amount, LocalDate today) {
        Map<UUID, Person> by = new LinkedHashMap<>();
        for (Running l : loans) {
            Person p = by.computeIfAbsent(l.memberId(), Person::new);
            p.add(l.loanId(), amount.applyAsLong(l));
            p.days = Math.max(p.days, l.daysLate(today));
            if (l.lastPaidOn() != null && (p.lastPaid == null || l.lastPaidOn().isAfter(p.lastPaid))) {
                p.lastPaid = l.lastPaidOn();
            }
        }
        return by.values().stream().sorted(LARGEST).toList();
    }

    // ---- Late loans -------------------------------------------------------------------------------------------------

    AskFound late(Args a) {
        Builder out = new Builder();
        List<Running> all = running(a);
        List<Running> late = all.stream().filter(l -> l.lateMinor() > 0).toList();
        String at = at(a);
        if (all.isEmpty()) {
            return out.say("late", "There are no running loans" + at + ", so none is late.")
                    .done();
        }
        if (late.isEmpty()) {
            return out.say(
                            "late",
                            "No loan is late" + at + ": "
                                    + (all.size() == 1
                                            ? "the 1 running loan has"
                                            : "all " + loans(all.size()) + " running have")
                                    + " paid everything that fell due before today.",
                            Link.to("loans"))
                    .done();
        }
        long minor = sum(late, Running::lateMinor);
        List<Person> who = people(late, Running::lateMinor, today);
        boolean every = late.size() == all.size();
        String count = every
                ? (all.size() == 1
                        ? "The 1 running loan" + at + " is late"
                        : "All " + loans(all.size()) + " running" + at + " are late")
                : late.size() + " of the " + all.size() + " running loans" + at + (late.size() == 1 ? " is" : " are")
                        + " late";
        long owed = sum(all, Running::owedMinor);
        String much = ": " + money(minor) + ", which is " + share(minor, owed) + " of the " + money(owed)
                + " borrowers still owe.";
        out.say(
                "late",
                count + much,
                count + ": " + money(minor) + ", or " + share(minor, owed) + " of what is owed.",
                "size",
                Link.to("late"));
        out.say(
                "late",
                "Not everyone is up to date" + at + ": "
                        + (every
                                ? "every running loan is late"
                                : late.size() + " of the " + all.size() + " running loans "
                                        + (late.size() == 1 ? "is" : "are") + " late")
                        + ", with " + money(minor) + " not paid on time.",
                Link.to("late"));
        most(
                out,
                "late_most",
                who,
                "has the most late money" + at,
                "have the most late money" + at,
                minor,
                "the late money");

        boolean byDays = "days".equals(a.order());
        List<Person> ranked = byDays
                ? who.stream()
                        .sorted(Comparator.comparingInt((Person p) -> -p.days).thenComparing(LARGEST))
                        .toList()
                : who;
        int k = Math.min(a.rows(), ranked.size());
        String of = n(ranked.size(), "borrower", "borrowers") + " who " + (ranked.size() == 1 ? "is" : "are") + " late"
                + at;
        if (ranked.size() > 1) {
            out.list(
                    "late_who",
                    top(k, ranked.size(), of, byDays ? "late the longest" : "with the most late money"),
                    ranked.stream().limit(k).map(this::lateRow).toList());
        }
        ages(out, late, at);
        long fresh = late.stream().filter(l -> l.daysLate(today) <= 7).count();
        if (fresh > 0 && fresh < late.size()) {
            long freshMinor =
                    sum(late.stream().filter(l -> l.daysLate(today) <= 7).toList(), Running::lateMinor);
            out.say(
                    "late_new",
                    loans(fresh) + at + (fresh == 1 ? " has" : " have") + " been late for a week or less, with "
                            + money(freshMinor) + " not paid.");
        }
        monthAgo(out, a);
        // Whole people, with all they are late with: the amount and the day told of one person are then of the same
        // loans.
        List<Person> callable = who.stream().filter(p -> p.days <= VERY_LATE).toList();
        List<Person> call = callable.isEmpty() ? who : callable;
        int c = Math.min(a.rows(), call.size());
        out.list(
                "late_call",
                (c == 1 ? "To call first" : "To call first, the most late money first")
                        + (callable.isEmpty() || callable.size() == who.size()
                                ? ":"
                                : ", leaving out those more than 90 days late:"),
                call.stream().limit(c).map(this::callRow).toList());
        Person first = call.getFirst();
        say(out, first, late);
        out.step("Call " + member(first.id) + " today and agree a day to pay.", Link.loan(first.loan));
        long old = late.stream().filter(l -> l.daysLate(today) > VERY_LATE).count();
        if (old > 0) {
            out.step(
                    old == 1
                            ? "Decide what to do with the loan that is more than 90 days late."
                            : "Go through the " + loans(old)
                                    + " more than 90 days late and decide what to do with each.",
                    Link.to("late"));
        }
        return out.done();
    }

    private Row lateRow(Person p) {
        return new Row(
                member(p.id) + ": " + money(p.minor) + " late" + p.on() + ", " + days(p.days)
                        + (p.loans > 1 ? " at most" : ""),
                Link.loan(p.loan));
    }

    private Row callRow(Person p) {
        return new Row(
                member(p.id) + ": " + money(p.minor) + " late" + p.on() + ", " + days(p.days)
                        + (p.loans > 1 ? " at most" : "") + ". "
                        + (p.lastPaid == null ? "No payment yet" : "Last paid on " + day(p.lastPaid)),
                Link.loan(p.loan));
    }

    /** Words the owner may use on the phone. */
    private void say(Builder out, Person p, List<Running> late) {
        LocalDate oldest = late.stream()
                .filter(l -> l.memberId().equals(p.id))
                .map(Running::oldestUnpaid)
                .min(Comparator.naturalOrder())
                .orElseThrow();
        out.say(
                "late_say",
                "To " + member(p.id) + " you could say: \"Good day. " + money(p.minor)
                        + " on your loan is late, and the first of it was due on " + day(oldest)
                        + ". Which day this week can you pay, and how much?\"",
                Link.loan(p.loan));
    }

    private void ages(Builder out, List<Running> late, String at) {
        String[] names = {"1 to 30 days late", "31 to 90 days late", "More than 90 days late"};
        int[] from = {1, 31, 91};
        int[] to = {30, 90, Integer.MAX_VALUE};
        List<Row> rows = new ArrayList<>();
        for (int i = 0; i < names.length; i++) {
            int lo = from[i];
            int hi = to[i];
            List<Running> in = late.stream()
                    .filter(l -> l.daysLate(today) >= lo && l.daysLate(today) <= hi)
                    .toList();
            if (!in.isEmpty()) {
                rows.add(new Row(names[i] + ": " + loans(in.size()) + ", " + money(sum(in, Running::lateMinor)), null));
            }
        }
        if (rows.size() > 1) {
            out.list("late_age", "How long the late loans" + at + " have been late:", rows);
        } else {
            int worst = late.stream().mapToInt(l -> l.daysLate(today)).max().orElse(0);
            out.say("late_age", "The longest any loan" + at + " has been late is " + days(worst) + ".");
        }
    }

    /** Late money today against the same day of last month, from the nightly record; both days are named. */
    private void monthAgo(Builder out, Args a) {
        if (a.officer() != null || !holds.test(LendingPerformance.PERMISSION) || reach.ownLoans()) {
            return;
        }
        LocalDate first = today.withDayOfMonth(1);
        LocalDate then = before(first, today)[1];
        if (!comparable(then)) {
            return;
        }
        PeriodFacts f = performance.facts(first, today, scopeOf(a));
        if (f.arrearsBeforeEndMinor() == null || !f.beforeTo().equals(then)) {
            return;
        }
        long was = f.arrearsBeforeEndMinor();
        long now = f.arrearsNowMinor();
        String at = at(a);
        String change = was == now
                ? "the same as on " + day(then) + "."
                : money(Math.abs(now - was)) + (now > was ? " more" : " less") + " than on " + day(then) + ".";
        out.say(
                "late_change",
                "Late money" + at + " is " + money(now) + " today, " + change,
                "That is " + change,
                "late",
                null);
    }

    private List<UUID> scopeOf(Args a) {
        return performance.branches(a.branch() == null ? null : List.of(a.branch()));
    }

    private static <T> long sum(List<T> rows, ToLongFunction<T> amount) {
        return rows.stream().mapToLong(amount).sum();
    }

    /** "X has the most ..., with its share"; several level at the top are told as level. */
    private void most(
            Builder out, String about, List<Person> ranked, String has, String have, long whole, String wholeWords) {
        if (ranked.isEmpty()) {
            return;
        }
        Person top = ranked.getFirst();
        List<Person> level = ranked.stream().filter(p -> p.minor == top.minor).toList();
        if (ranked.size() == 1) {
            out.say(
                    about,
                    "Only " + member(top.id) + " " + has.replace(" the most", "") + ": " + money(top.minor) + ".",
                    Link.loan(top.loan));
        } else if (level.size() == 1) {
            out.say(
                    about,
                    member(top.id) + " " + has + ": " + money(top.minor) + top.on() + ", " + share(top.minor, whole)
                            + " of " + wholeWords + ".",
                    Link.loan(top.loan));
        } else if (level.size() <= 3) {
            out.say(
                    about,
                    list(level.stream().map(p -> member(p.id)).toList()) + " " + have + ", " + money(top.minor)
                            + " each.");
        } else {
            out.say(about, level.size() + " borrowers are level at the top, with " + money(top.minor) + " each.");
        }
    }

    // ---- Who owes ---------------------------------------------------------------------------------------------------

    AskFound owes(Args a) {
        Builder out = new Builder();
        List<Running> all = running(a);
        String at = at(a);
        if (all.isEmpty()) {
            return out.say("owed", "No borrower" + at + " owes you anything on a loan now.")
                    .done();
        }
        List<Person> who = people(all, Running::owedMinor, today);
        long owed = sum(all, Running::owedMinor);
        long late = sum(all, Running::lateMinor);
        out.say(
                "owed",
                n(who.size(), "borrower", "borrowers") + at + (who.size() == 1 ? " owes" : " owe") + " you "
                        + money(owed) + " in all, on " + loans(all.size()) + ".",
                Link.to("loans"));
        most(out, "owed_most", who, "owes the most" + at, "owe the most" + at, owed, "all that borrowers owe");
        int k = Math.min(a.rows(), who.size());
        Map<UUID, Long> lateBy = all.stream()
                .collect(Collectors.groupingBy(Running::memberId, Collectors.summingLong(Running::lateMinor)));
        if (who.size() > 1) {
            out.list(
                    "owed_who",
                    top(k, who.size(), n(who.size(), "borrower", "borrowers") + at, "who owe the most"),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(
                                    member(p.id) + ": " + money(p.minor) + p.on() + ", "
                                            + (lateBy.get(p.id) == 0
                                                    ? "nothing late"
                                                    : money(lateBy.get(p.id)) + " of it late"),
                                    Link.loan(p.loan)))
                            .toList());
            if (who.size() > 10) {
                long ten = who.stream().limit(10).mapToLong(p -> p.minor).sum();
                out.say(
                        "owed_top",
                        "The 10 borrowers" + at + " who owe the most hold " + share(ten, owed)
                                + " of all that is owed.");
            }
        }
        out.say(
                "owed_late",
                late == 0
                        ? "None of what is owed" + at + " is late."
                        : "Of the " + money(owed) + " owed" + at + ", " + money(late) + " is late.");
        Person first = who.getFirst();
        out.step("Look at " + member(first.id) + "'s loan and the days it falls due.", Link.loan(first.loan));
        return out.done();
    }

    // ---- What falls due ---------------------------------------------------------------------------------------------

    AskFound due(Args a) {
        AskWhen w =
                AskWhen.ahead(a.when() == null && a.from() == null ? "next_7_days" : a.when(), a.from(), a.to(), today);
        if (w == null) {
            throw new Unusable("These days are over or cannot be read. For days that are over use payments_received.");
        }
        Builder out = new Builder();
        String at = at(new Args(null, null, null, a.branch(), null, null, null, null, null, null, null, null));
        List<Due> due = records.due(w.from(), w.to(), a.branch());
        List<Running> all = records.running(a.branch());
        List<Running> late = all.stream().filter(l -> l.lateMinor() > 0).toList();
        long minor = sum(due, Due::minor);
        all.stream()
                .filter(l -> l.nextDue() != null)
                .map(Running::nextDue)
                .min(Comparator.naturalOrder())
                .filter(first -> !due.isEmpty())
                .ifPresent(first -> {
                    List<Running> on =
                            all.stream().filter(l -> first.equals(l.nextDue())).toList();
                    List<UUID> from =
                            on.stream().map(Running::memberId).distinct().toList();
                    out.say(
                            "due_first",
                            "The next money due" + at + " is " + money(sum(on, Running::nextMinor)) + ", "
                                    + (first.equals(today) ? "today, " + day(first) : "on " + weekday(first))
                                    + ", from "
                                    + (from.size() <= 2
                                            ? list(from.stream()
                                                    .map(AskLookups::member)
                                                    .toList())
                                            : from.size() + " borrowers")
                                    + ".",
                            from.size() == 1 ? Link.loan(on.getFirst().loanId()) : null);
                });
        if (due.isEmpty()) {
            out.say("due", "Nothing falls due from borrowers" + at + " " + w.words() + ".");
            all.stream()
                    .filter(l -> l.nextDue() != null && l.nextDue().isAfter(w.to()))
                    .min(Comparator.comparing(Running::nextDue))
                    .ifPresent(l -> out.say(
                            "due_next",
                            "The next day something falls due" + at + " after that is " + day(l.nextDue()) + "."));
        } else {
            Set<UUID> loans = due.stream().map(Due::loanId).collect(Collectors.toSet());
            out.say(
                    "due",
                    money(minor) + " falls due from borrowers" + at + " " + w.words() + ", on " + loans(loans.size())
                            + ".",
                    Link.to("insights"));
            Map<UUID, Person> by = new LinkedHashMap<>();
            Map<UUID, Set<LocalDate>> on = new LinkedHashMap<>();
            for (Due d : due) {
                by.computeIfAbsent(d.memberId(), Person::new).add(d.loanId(), d.minor());
                on.computeIfAbsent(d.memberId(), x -> new java.util.TreeSet<>()).add(d.on());
            }
            List<Person> who = by.values().stream().sorted(LARGEST).toList();
            int k = Math.min(a.rows(), who.size());
            out.list(
                    "due_who",
                    who.size() == 1
                            ? "The 1 borrower with money due" + at + " " + w.words() + ":"
                            : top(
                                    k,
                                    who.size(),
                                    who.size() + " borrowers with money due" + at + " " + w.words(),
                                    "with the most due"),
                    who.size() == 1
                            ? "It is due from:"
                            : top(k, who.size(), who.size() + " borrowers", "with the most due"),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(
                                    member(p.id) + ": " + money(p.minor) + ", "
                                            + (on.get(p.id).size() == 1
                                                    ? "on "
                                                            + day(on.get(p.id)
                                                                    .iterator()
                                                                    .next())
                                                    : "on " + on.get(p.id).size() + " days"),
                                    Link.loan(p.loan)))
                            .toList());
            if (!w.from().equals(w.to())) {
                heaviest(out, due, at, w);
            }
            Set<UUID> lateLoans = late.stream().map(Running::loanId).collect(Collectors.toSet());
            long already = loans.stream().filter(lateLoans::contains).count();
            if (already > 0) {
                out.say(
                        "due_already",
                        already == loans.size()
                                ? "Every loan with money due" + at + " " + w.words()
                                        + " is already late with an earlier payment."
                                : already + " of the " + loans(loans.size()) + " with money due" + at + " " + w.words()
                                        + (already == 1 ? " is" : " are") + " already late with an earlier payment.",
                        already == loans.size()
                                ? "Every loan with money due then is already late with an earlier payment."
                                : already + " of the " + loans(loans.size()) + " with money due"
                                        + (already == 1 ? " is" : " are") + " already late with an earlier payment.",
                        null);
            }
            out.step("Remind " + member(who.getFirst().id) + " before the day.", Link.loan(who.getFirst().loan));
        }
        if (!late.isEmpty()) {
            long lateMinor = sum(late, Running::lateMinor);
            out.say(
                    "due_late",
                    money(lateMinor) + at + " is already late from earlier days, on " + loans(late.size()) + ".",
                    Link.to("late"));
            if (minor > 0) {
                out.say(
                        "due_both",
                        "What falls due" + at + " " + w.words() + " and what is already late come to "
                                + money(minor + lateMinor) + " together.",
                        "With what is already late, that is " + money(minor + lateMinor) + " to collect.",
                        null);
            }
        }
        return out.done();
    }

    private void heaviest(Builder out, List<Due> due, String at, AskWhen w) {
        Map<LocalDate, Long> by = due.stream()
                .collect(Collectors.groupingBy(Due::on, java.util.TreeMap::new, Collectors.summingLong(Due::minor)));
        long most = by.values().stream().mapToLong(Long::longValue).max().orElse(0);
        List<LocalDate> top = by.entrySet().stream()
                .filter(e -> e.getValue() == most)
                .map(Map.Entry::getKey)
                .toList();
        if (by.size() > 1 && top.size() == 1) {
            out.say(
                    "due_day",
                    "The day with the most due" + at + " " + w.words() + " is " + weekday(top.getFirst()) + ", with "
                            + money(most) + ".",
                    "The heaviest day is " + weekday(top.getFirst()) + ", with " + money(most) + ".",
                    null);
        }
    }

    private String weekday(LocalDate d) {
        return d.getDayOfWeek().getDisplayName(java.time.format.TextStyle.FULL, Locale.UK) + " " + day(d);
    }

    // ---- What came in and went out ----------------------------------------------------------------------------------

    AskFound received(Args a) {
        AskWhen w = past(a, "this_month");
        Builder out = new Builder();
        String at = at(a);
        List<Paid> paid = paid(w.from(), w.to(), a);
        long minor = sum(paid, Paid::minor);
        LocalDate[] b = before(w.from(), w.to());
        out.say(
                "paid",
                (paid.isEmpty()
                                ? "No borrower" + at + " paid anything " + w.words() + "."
                                : "Borrowers" + at + " paid " + money(minor) + " " + w.words() + ", on "
                                        + loans(paid.size()) + ".")
                        + (comparable(b[0]) ? against(minor, sum(paid(b[0], b[1], a), Paid::minor), b) : ""),
                Link.to("performance"));
        if (!comparable(b[0])) {
            tooEarly(out, "paid_change", b);
        }
        if (!paid.isEmpty()) {
            Map<UUID, Person> by = new LinkedHashMap<>();
            Map<UUID, LocalDate> last = new LinkedHashMap<>();
            for (Paid p : paid) {
                by.computeIfAbsent(p.memberId(), Person::new).add(p.loanId(), p.minor());
                last.merge(p.memberId(), p.lastOn(), (x, y) -> x.isAfter(y) ? x : y);
            }
            List<Person> who = by.values().stream().sorted(LARGEST).toList();
            int k = Math.min(a.rows(), who.size());
            out.list(
                    "paid_who",
                    who.size() == 1
                            ? "The 1 borrower" + at + " who paid " + w.words() + ":"
                            : top(
                                    k,
                                    who.size(),
                                    who.size() + " borrowers" + at + " who paid " + w.words(),
                                    "who paid the most"),
                    who.size() == 1
                            ? "Paid by:"
                            : top(k, who.size(), who.size() + " borrowers who paid", "who paid the most"),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(
                                    member(p.id) + ": " + money(p.minor)
                                            + (w.from().equals(w.to()) ? "" : ", last on " + day(last.get(p.id))),
                                    Link.loan(p.loan)))
                            .toList());
        }
        unpaid(out, a, w, paid);
        return out.done();
    }

    /** Loans with something unpaid from these days and not one payment in them. */
    private void unpaid(Builder out, Args a, AskWhen w, List<Paid> paid) {
        LocalDate end = w.to().isBefore(today) ? w.to() : today.minusDays(1);
        if (end.isBefore(w.from())) {
            return;
        }
        Set<UUID> payers = paid.stream().map(Paid::loanId).collect(Collectors.toSet());
        Set<UUID> mine = running(a).stream().map(Running::loanId).collect(Collectors.toSet());
        Map<UUID, Person> by = new LinkedHashMap<>();
        for (Due d : records.due(w.from(), end, a.branch())) {
            if (mine.contains(d.loanId()) && !payers.contains(d.loanId())) {
                by.computeIfAbsent(d.memberId(), Person::new).add(d.loanId(), d.minor());
            }
        }
        List<Person> who = by.values().stream().sorted(LARGEST).toList();
        String days = AskWhen.span(w.from(), end, today);
        String at = at(a);
        if (who.isEmpty()) {
            boolean owing = records.due(w.from(), end, a.branch()).stream().anyMatch(d -> mine.contains(d.loanId()));
            out.say(
                    "unpaid",
                    owing
                            ? "Every running loan" + at + " with money still unpaid from " + days
                                    + " had at least one payment in those days."
                            : "Nothing that fell due from " + days + " is still unpaid on a running loan" + at + ".");
            return;
        }
        int k = Math.min(a.rows(), who.size());
        out.list(
                "unpaid",
                n(who.size(), "borrower", "borrowers") + at + " had money fall due from " + days
                        + ", still owe it, and made no payment on that loan in those days"
                        + (k < who.size() ? ". The " + k + " with the most:" : ":"),
                who.stream()
                        .limit(k)
                        .map(p -> new Row(
                                member(p.id) + ": " + money(p.minor) + " unpaid from those days", Link.loan(p.loan)))
                        .toList());
    }

    private List<Paid> paid(LocalDate from, LocalDate to, Args a) {
        return records.paid(from, to, a.branch()).stream()
                .filter(p -> a.officer() == null || a.officer().equals(p.officerId()))
                .toList();
    }

    private void compared(Builder out, String about, String who, long now, long was, AskWhen w, LocalDate[] b) {
        String then = "from " + AskWhen.span(b[0], b[1], today);
        if (b[0].equals(b[1])) {
            then = "on " + day(b[0]);
        }
        out.say(
                about,
                now == was
                        ? who + " " + money(now) + " " + w.words() + ", the same as " + then + "."
                        : who + " " + money(now) + " " + w.words() + ", " + money(Math.abs(now - was))
                                + (now > was ? " more" : " less") + " than the " + money(was) + " " + then + ".");
    }

    /** " That is X more than from 1 to 23 November (Y)." */
    private String against(long now, long was, LocalDate[] b) {
        String then = b[0].equals(b[1]) ? "on " + day(b[0]) : "from " + AskWhen.span(b[0], b[1], today);
        if (now == was) {
            return " " + (now == 0 ? "It was also nothing " + then : "That is the same as " + then) + ".";
        }
        return was == 0
                ? " There was nothing " + then + "."
                : now == 0
                        ? " It was " + money(was) + " " + then + "."
                        : " That is " + money(Math.abs(now - was)) + (now > was ? " more" : " less") + " than " + then
                                + " (" + money(was) + ").";
    }

    private void tooEarly(Builder out, String about, LocalDate[] b) {
        if (reach.completeSince() != null) {
            out.say(
                    about,
                    "A fair comparison with " + AskWhen.span(b[0], b[1], today)
                            + " is not possible: BMS has held the whole loan" + " book only since "
                            + day(reach.completeSince()) + ".");
        }
    }

    AskFound given(Args a) {
        AskWhen w = past(a, "this_month");
        Builder out = new Builder();
        String at = at(a);
        List<Lent> lent = lent(w.from(), w.to(), a);
        long minor = sum(lent, Lent::minor);
        LocalDate[] b = before(w.from(), w.to());
        out.say(
                "lent",
                (lent.isEmpty()
                                ? "You lent out nothing" + at + " " + w.words() + "."
                                : "You lent out " + money(minor) + at + " " + w.words() + ", in " + loans(lent.size())
                                        + ".")
                        + (comparable(b[0]) ? against(minor, sum(lent(b[0], b[1], a), Lent::minor), b) : ""),
                Link.to("performance"));
        if (!comparable(b[0])) {
            tooEarly(out, "lent_change", b);
        }
        if (!lent.isEmpty()) {
            Map<UUID, Person> by = new LinkedHashMap<>();
            lent.forEach(l -> by.computeIfAbsent(l.memberId(), Person::new).add(l.loanId(), l.minor()));
            List<Person> who = by.values().stream().sorted(LARGEST).toList();
            int k = Math.min(a.rows(), who.size());
            out.list(
                    "lent_who",
                    who.size() == 1
                            ? "The 1 borrower" + at + " who got a loan " + w.words() + ":"
                            : top(
                                    k,
                                    who.size(),
                                    who.size() + " borrowers" + at + " who got a loan " + w.words(),
                                    "with the most lent to them"),
                    who.size() == 1
                            ? "It went to:"
                            : top(
                                    k,
                                    who.size(),
                                    who.size() + " borrowers who got a loan",
                                    "with the most lent to them"),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(member(p.id) + ": " + money(p.minor) + p.on(), Link.loan(p.loan)))
                            .toList());
            out.say(
                    "lent_average",
                    "The average loan given" + at + " " + w.words() + " was "
                            + money(Math.round((double) minor / lent.size())) + ".",
                    "The average loan was " + money(Math.round((double) minor / lent.size())) + ".",
                    null);
        }
        return out.done();
    }

    private List<Lent> lent(LocalDate from, LocalDate to, Args a) {
        return records.lent(from, to, a.branch()).stream()
                .filter(p -> a.officer() == null || a.officer().equals(p.officerId()))
                .toList();
    }

    AskFound finished(Args a) {
        AskWhen w = past(a, "last_90_days");
        Builder out = new Builder();
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        List<Closed> closed = records.closed(w.from(), w.to(), a.branch());
        if (closed.isEmpty()) {
            return out.say("closed", "No loan" + at + " was paid off " + w.words() + ".")
                    .done();
        }
        out.say(
                "closed",
                loans(closed.size()) + at + (closed.size() == 1 ? " was" : " were") + " paid off " + w.words() + ".");
        Map<UUID, Closed> free = new LinkedHashMap<>();
        closed.stream().filter(c -> !c.another()).forEach(c -> free.putIfAbsent(c.memberId(), c));
        if (free.isEmpty()) {
            return out.say(
                            "free",
                            "Every borrower" + at + " who paid off a loan " + w.words() + " has another running now.")
                    .done();
        }
        List<Closed> who = List.copyOf(free.values());
        int k = Math.min(a.rows(), who.size());
        out.list(
                "free",
                n(who.size(), "borrower", "borrowers") + at + " paid off a loan " + w.words() + " and "
                        + (who.size() == 1 ? "has" : "have") + " no loan now"
                        + (k < who.size() ? ". The " + k + " latest:" : ":"),
                who.stream()
                        .limit(k)
                        .map(c -> new Row(
                                member(c.memberId()) + ": a loan of " + money(c.principalMinor()) + ", paid off on "
                                        + day(c.on()),
                                Link.loan(c.loanId())))
                        .toList());
        return out.step(
                        "Ask " + member(who.getFirst().memberId()) + " if they need another loan.",
                        Link.loan(who.getFirst().loanId()))
                .done();
    }

    // ---- One borrower -----------------------------------------------------------------------------------------------

    AskFound borrower(Args a) {
        if (a.member() == null) {
            throw new Unusable("Give the code of one member, such as M1, from the question or an earlier lookup.");
        }
        Story s = records.story(a.member());
        Builder out = new Builder();
        String who = member(a.member());
        if (s == null) {
            return out.say("person", "You do not have access to this member's page. Ask your manager.")
                    .done();
        }
        UUID open = s.running().stream()
                .max(Comparator.comparingLong(Running::owedMinor))
                .map(Running::loanId)
                .orElse(null);
        Link link = open == null ? new Link("member", a.member()) : Link.loan(open);
        long owed = sum(s.running(), Running::owedMinor);
        long late = sum(s.running(), Running::lateMinor);
        int daysLate =
                s.running().stream().mapToInt(l -> l.daysLate(today)).max().orElse(0);
        if (s.running().isEmpty()) {
            out.say(
                    "person",
                    who
                            + (reach.everything()
                                    ? " has no running loan now, so owes nothing on one."
                                    : " has no running loan now among those you can see."),
                    link);
        } else {
            out.say(
                    "person",
                    who + " owes " + money(owed)
                            + (s.running().size() == 1
                                    ? ""
                                    : " on " + loans(s.running().size())) + ". "
                            + (late == 0
                                    ? "Nothing is late."
                                    : money(late) + " of it is late, by " + days(daysLate)
                                            + (s.running().size() > 1 ? " at most." : ".")),
                    link);
            for (Running l : s.running().stream().limit(3).toList()) {
                out.say(
                        "person_loan_" + l.loanId(),
                        who + " got a loan of " + loan(l),
                        "The loan was " + loan(l),
                        Link.loan(l.loanId()));
            }
            s.running().stream()
                    .filter(l -> l.nextDue() != null)
                    .min(Comparator.comparing(Running::nextDue))
                    .ifPresent(l -> out.say(
                            "person_next",
                            who + "'s next instalment is " + next(l),
                            "The next instalment is " + next(l),
                            Link.loan(l.loanId())));
        }
        // A person who sees some branches, or only their own loans, may be shown part of what this member has with the
        // business.
        String seen = reach.everything() ? "" : ", as far as you can see";
        String paid = s.lastPaidOn() == null
                ? "ade no loan payment yet" + seen + "."
                : "ast paid on " + day(s.lastPaidOn()) + ", " + money(s.lastPaidMinor()) + ", and has paid "
                        + money(s.paidMinor()) + " on loans in all" + seen + ".";
        out.say(
                "person_paid",
                who + (s.lastPaidOn() == null ? " has m" : " l") + paid,
                s.lastPaidOn() == null ? "They have m" + paid : "L" + paid,
                null);
        if (s.past() + s.pastUnpaid() > 0) {
            int slow = s.past() - s.pastOnTime();
            String so = n(s.pastOnTime(), "instalment", "instalments") + " on time and " + (slow == 0 ? "none" : slow)
                    + " late so far"
                    + (s.pastUnpaid() == 0
                            ? "."
                            : ", and " + s.pastUnpaid() + " that fell due " + (s.pastUnpaid() == 1 ? "is" : "are")
                                    + " not paid in full.");
            out.say("person_habit", who + " paid " + so, "They paid " + so, null);
        }
        String before = s.finished() == 0
                ? " not paid off a loan with you before" + seen + "."
                : " paid off " + loans(s.finished()) + " before, " + money(s.finishedMinor()) + " in all" + seen + ".";
        out.say("person_before", who + " has" + before, "They have" + before, null);
        if (s.writtenOff() > 0) {
            out.say(
                    "person_lost",
                    loans(s.writtenOff()) + " of " + who + (s.writtenOff() == 1 ? " was" : " were") + " written off.");
        }
        for (Promise p : s.promises().stream().limit(2).toList()) {
            out.say("person_promise", promise(p) + ".", Link.loan(p.loanId()));
        }
        if (late > 0) {
            Person p = people(
                            s.running().stream().filter(l -> l.lateMinor() > 0).toList(), Running::lateMinor, today)
                    .getFirst();
            say(out, p, s.running().stream().filter(l -> l.lateMinor() > 0).toList());
            out.step("Call " + who + " today and agree a day to pay.", Link.loan(p.loan));
        } else {
            out.step("Open " + who + "'s page before you decide on another loan.", link);
        }
        return out.done();
    }

    private String loan(Running l) {
        return money(l.principalMinor())
                + (l.lentOn() == null ? "" : ", given on " + fullDay(l.lentOn()))
                + (l.lastDue() == null
                        ? "."
                        : l.lastDue().isBefore(today)
                                ? ". Its last instalment was due on " + fullDay(l.lastDue()) + "."
                                : ". Its last instalment is due on " + fullDay(l.lastDue()) + ".");
    }

    private String next(Running l) {
        return money(l.nextMinor()) + ", due " + (l.nextDue().equals(today) ? "today" : "on " + day(l.nextDue())) + ".";
    }

    private String fullDay(LocalDate d) {
        return AskWhen.day(d, today);
    }

    private String promise(Promise p) {
        return member(p.memberId()) + " promised " + money(p.minor())
                + (p.on().isBefore(today)
                        ? " by " + day(p.on()) + ", and the promise is still open"
                        : p.on().equals(today) ? " for today" : " by " + day(p.on()));
    }

    AskFound promises(Args a) {
        Builder out = new Builder();
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        List<Promise> all = records.promises(a.branch());
        if (all.isEmpty()) {
            return out.say("promises", "No promise to pay" + at + " is open now.")
                    .done();
        }
        long over = all.stream().filter(p -> p.on().isBefore(today)).count();
        long now = all.stream().filter(p -> p.on().equals(today)).count();
        out.say(
                "promises",
                n(all.size(), "promise to pay is", "promises to pay are") + " open" + at + ", "
                        + money(sum(all, Promise::minor))
                        + " in all. The day has passed for " + (over == 0 ? "none" : over) + ", and "
                        + (now == 0 ? "none" : now)
                        + (now > 1 ? " are" : " is") + " for today.");
        int k = Math.min(a.rows(), all.size());
        out.list(
                "promises_who",
                k < all.size() ? "The " + k + " with the earliest day:" : "The open promises, earliest day first:",
                all.stream()
                        .limit(k)
                        .map(p -> new Row(promise(p), Link.loan(p.loanId())))
                        .toList());
        return out.step(
                        "Call " + member(all.getFirst().memberId()) + " about the promise.",
                        Link.loan(all.getFirst().loanId()))
                .done();
    }

    // ---- Officers and branches --------------------------------------------------------------------------------------

    private static final class Side {
        final UUID id;
        long loans;
        long owed;
        long late;
        long lateLoans;

        Side(UUID id) {
            this.id = id;
        }

        void add(Running l) {
            loans++;
            owed += l.owedMinor();
            late += l.lateMinor();
            lateLoans += l.lateMinor() > 0 ? 1 : 0;
        }

        /** Late money of each shilling owed, to compare books of different sizes. */
        double part() {
            return owed == 0 ? 0 : (double) late / owed;
        }
    }

    private static List<Side> sides(List<Running> loans, Function<Running, UUID> of) {
        Map<UUID, Side> by = new LinkedHashMap<>();
        loans.stream()
                .filter(l -> of.apply(l) != null)
                .forEach(l -> by.computeIfAbsent(of.apply(l), Side::new).add(l));
        return by.values().stream()
                .sorted(Comparator.comparingDouble(Side::part)
                        .thenComparing(
                                Comparator.comparingLong((Side s) -> s.owed).reversed())
                        .thenComparing(s -> s.id.toString()))
                .toList();
    }

    AskFound officers(Args a) {
        Builder out = new Builder();
        if (reach.ownLoans()) {
            return out.say(
                            "officers",
                            "You can see only the loans you are the officer for, so officers cannot be compared.")
                    .done();
        }
        List<Side> all = sides(records.running(a.branch()), Running::officerId);
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        Map<UUID, long[]> money = collected(a);
        if (a.officer() != null) {
            return officer(out, a.officer(), at, all, money);
        }
        List<Side> fair = all.stream().filter(s -> s.loans >= FAIR_LOANS).toList();
        if (fair.size() < 2) {
            out.say(
                    "officers",
                    "Officers cannot be compared fairly" + at + ": " + (fair.isEmpty() ? "none has" : "only one has")
                            + " " + FAIR_LOANS + " or more running loans.");
        } else {
            String of = "Of the " + fair.size() + " loan officers with " + FAIR_LOANS + " or more running loans" + at
                    + ", ";
            edge(out, "officers_best", of, fair, true, 'O');
            edge(out, "officers_worst", of, fair, false, 'O');
            collectedMost(out, of, fair, money);
        }
        if (all.size() == 1) {
            out.say("officers_all", side('O', all.getFirst(), money.get(all.getFirst().id)) + ".");
        } else if (!all.isEmpty()) {
            out.list(
                    "officers_all",
                    "Each loan officer" + at + ", the smallest part late first:",
                    all.stream()
                            .map(s -> new Row(side('O', s, money.get(s.id)), null))
                            .toList());
        }
        if (fair.size() < all.size() && fair.size() >= 2) {
            long few = all.size() - fair.size();
            out.say(
                    "officers_few",
                    n(few, "officer", "officers") + at + " with fewer than " + FAIR_LOANS + " running loans "
                            + (few == 1 ? "is" : "are") + " left out of the comparison: one borrower would decide it.");
        }
        out.say(
                "officers_care",
                "Officers do not all have the same kind of borrowers, so late loans are a reason to ask, not proof of poor work.");
        if (fair.size() >= 2 && fair.getLast().late > 0) {
            out.step(
                    "Go through the late loans together with " + token('O', fair.getLast().id) + ".",
                    Link.to("insights"));
        }
        return out.done();
    }

    private AskFound officer(Builder out, UUID id, String at, List<Side> all, Map<UUID, long[]> money) {
        String who = token('O', id);
        Side s = all.stream().filter(x -> x.id.equals(id)).findFirst().orElse(null);
        if (s == null) {
            return out.say("officer", who + " is not the officer of any running loan" + at + " now.")
                    .done();
        }
        out.say("officer", side('O', s, null) + ".");
        List<Side> fair = all.stream().filter(x -> x.loans >= FAIR_LOANS).toList();
        if (s.loans >= FAIR_LOANS && fair.size() >= 2) {
            long better = fair.stream().filter(x -> x.part() < s.part()).count();
            long level = fair.stream().filter(x -> x.part() == s.part()).count();
            out.say(
                    "officer_place",
                    better == 0
                            ? (level > 1
                                            ? who + " is level with the smallest part late"
                                            : who + " has the smallest part late")
                                    + " of the " + fair.size() + " officers with "
                                    + FAIR_LOANS + " or more running loans" + at + "."
                            : better + " of the other " + (fair.size() - 1) + " officers with " + FAIR_LOANS
                                    + " or more running loans" + at + (better == 1 ? " has" : " have")
                                    + " a smaller part late than " + who + ".");
        } else if (s.loans < FAIR_LOANS) {
            out.say(
                    "officer_place",
                    who + " has fewer than " + FAIR_LOANS + " running loans" + at + ", too few to compare fairly.");
        }
        long[] m = money.get(id);
        if (m != null) {
            LocalDate first = today.withDayOfMonth(1);
            AskWhen w = AskWhen.past("this_month", null, null, today);
            compared(out, "officer_paid", "Borrowers of " + who + at + " paid", m[0], m[1], w, before(first, today));
        }
        out.say(
                "officers_care",
                "Officers do not all have the same kind of borrowers, so late loans are a reason to ask, not proof of poor work.");
        return out.step("Go through the loans together with " + who + ".", Link.to("insights"))
                .done();
    }

    /** What borrowers of each officer paid this month and in the same days of last month; empty when that cannot be compared. */
    private Map<UUID, long[]> collected(Args a) {
        LocalDate first = today.withDayOfMonth(1);
        LocalDate[] b = before(first, today);
        Map<UUID, long[]> out = new LinkedHashMap<>();
        if (!comparable(b[0])) {
            return out;
        }
        for (Paid p : records.paid(first, today, a.branch())) {
            out.computeIfAbsent(p.officerId(), k -> new long[2])[0] += p.minor();
        }
        for (Paid p : records.paid(b[0], b[1], a.branch())) {
            out.computeIfAbsent(p.officerId(), k -> new long[2])[1] += p.minor();
        }
        return out;
    }

    private String side(char kind, Side s, long[] m) {
        return token(kind, s.id) + ": " + n(s.loans, "running loan", "running loans") + ", " + money(s.owed) + " owed, "
                + (s.late == 0
                        ? "nothing late"
                        : money(s.late) + " late on " + loans(s.lateLoans) + ", " + share(s.late, s.owed)
                                + " of what is owed")
                + (m == null ? "" : ". Paid in this month: " + money(m[0]));
    }

    private void edge(Builder out, String about, String of, List<Side> ranked, boolean best, char kind) {
        Side s = best ? ranked.getFirst() : ranked.getLast();
        long level = ranked.stream().filter(x -> x.part() == s.part()).count();
        if (level == ranked.size()) {
            if (best) {
                out.say(about, of + "all have the same part of their money late, " + share(s.late, s.owed) + ".");
            }
            return;
        }
        if (level > 1) {
            List<String> names = ranked.stream()
                    .filter(x -> x.part() == s.part())
                    .map(x -> token(kind, x.id))
                    .toList();
            out.say(
                    about,
                    of + list(names) + " are level with the " + (best ? "smallest" : "largest") + " part late, "
                            + (s.late == 0 ? "nothing at all" : share(s.late, s.owed)) + ".");
            return;
        }
        out.say(
                about,
                of + token(kind, s.id) + " has the " + (best ? "smallest" : "largest") + " part late: "
                        + (s.late == 0
                                ? "nothing of the " + money(s.owed) + " owed."
                                : money(s.late) + " of the " + money(s.owed) + " owed, " + share(s.late, s.owed)
                                        + "."));
    }

    private void collectedMost(Builder out, String of, List<Side> fair, Map<UUID, long[]> money) {
        List<Side> ranked = fair.stream()
                .filter(s -> money.containsKey(s.id))
                .sorted(Comparator.comparingLong((Side s) -> money.get(s.id)[0]).reversed())
                .toList();
        if (ranked.size() < 2 || money.get(ranked.get(0).id)[0] == money.get(ranked.get(1).id)[0]) {
            return;
        }
        Side s = ranked.getFirst();
        out.say(
                "officers_paid",
                of + "borrowers of " + token('O', s.id) + " paid the most this month so far, "
                        + money(money.get(s.id)[0]) + ", with " + money(s.owed) + " still owed.");
    }

    AskFound branches(Args a) {
        Builder out = new Builder();
        if (reach.branches().size() < 2) {
            return out.say("branches", "There is only one open branch you can see, so there is nothing to compare.")
                    .done();
        }
        List<Side> all = sides(records.running(null), Running::branchId).stream()
                .filter(s -> reach.branches().containsKey(s.id))
                .toList();
        long[] none = {0, 0};
        Map<UUID, long[]> money = new LinkedHashMap<>();
        records.paid(today.withDayOfMonth(1), today, null)
                .forEach(p -> money.computeIfAbsent(p.branchId(), k -> new long[2])[0] += p.minor());
        List<Side> fair = all.stream().filter(s -> s.loans >= FAIR_LOANS).toList();
        if (fair.size() >= 2) {
            String of = "Of the " + fair.size() + " branches with " + FAIR_LOANS + " or more running loans, ";
            edge(out, "branches_best", of, fair, true, 'B');
            edge(out, "branches_worst", of, fair, false, 'B');
        }
        List<Side> size = all.stream()
                .sorted(Comparator.comparingLong((Side s) -> s.owed).reversed())
                .toList();
        if (size.size() >= 2 && size.get(0).owed > size.get(1).owed) {
            out.say(
                    "branches_size",
                    token('B', size.getFirst().id) + " is the branch owed the most: " + money(size.getFirst().owed)
                            + " on " + loans(size.getFirst().loans) + ".");
        }
        out.list(
                "branches_all",
                "Each branch with running loans, the smallest part late first:",
                all.stream()
                        .map(s -> new Row(side('B', s, money.getOrDefault(s.id, none)), null))
                        .toList());
        long empty = reach.branches().size() - all.size();
        if (empty > 0) {
            out.say("branches_none", n(empty, "open branch has", "open branches have") + " no running loan.");
        }
        return out.done();
    }

    // ---- Ending, waiting, cash --------------------------------------------------------------------------------------

    AskFound ending(Args a) {
        int within = Math.clamp(a.days() == null ? 30 : a.days(), 1, 365);
        LocalDate until = today.plusDays(within);
        String at = at(a);
        Builder out = new Builder();
        List<Running> soon = running(a).stream()
                .filter(l -> l.lastDue() != null
                        && !l.lastDue().isBefore(today)
                        && !l.lastDue().isAfter(until))
                .sorted(Comparator.comparing(Running::lastDue)
                        .thenComparing(
                                Comparator.comparingLong(Running::owedMinor).reversed()))
                .toList();
        List<Running> over = running(a).stream()
                .filter(l -> l.lastDue() != null && l.lastDue().isBefore(today))
                .toList();
        if (soon.isEmpty()) {
            out.say(
                    "ending",
                    "No running loan" + at + " has its last instalment due from today to " + day(until) + ".");
        } else {
            out.say(
                    "ending",
                    n(soon.size(), "running loan" + at + " has its", "running loans" + at + " have their")
                            + " last instalment due from today to " + day(until) + ", with "
                            + money(sum(soon, Running::owedMinor))
                            + " still to pay.");
            int k = Math.min(a.rows(), soon.size());
            out.list(
                    "ending_who",
                    k < soon.size() ? "The first " + k + " to end:" : "The first to end first:",
                    soon.stream()
                            .limit(k)
                            .map(l -> new Row(
                                    member(l.memberId()) + ": ends on " + day(l.lastDue()) + ", " + money(l.owedMinor())
                                            + " still to pay" + (l.lateMinor() > 0 ? ", already late" : ""),
                                    Link.loan(l.loanId())))
                            .toList());
            Running big = soon.stream()
                    .max(Comparator.comparingLong(Running::owedMinor))
                    .orElseThrow();
            out.step("Ask " + member(big.memberId()) + " now how the rest will be paid.", Link.loan(big.loanId()));
        }
        if (!over.isEmpty()) {
            out.say(
                    "ending_over",
                    n(over.size(), "running loan" + at + " is", "running loans" + at + " are")
                            + " already past the last instalment day, with " + money(sum(over, Running::owedMinor))
                            + " still to pay.",
                    Link.to("late"));
        }
        return out.done();
    }

    AskFound applications(Args a) {
        Builder out = new Builder();
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        List<Asked> all = records.applications(a.branch());
        if (all.isEmpty()) {
            return out.say("waiting", "No loan application" + at + " is waiting now.")
                    .done();
        }
        out.say(
                "waiting",
                n(all.size(), "loan application is", "loan applications are") + " waiting" + at + ", "
                        + money(sum(all, Asked::minor)) + " in all.",
                Link.to("loans"));
        String[] steps = {"submitted", "appraised", "approved"};
        String[] words = {"waiting to be appraised", "waiting for a decision", "approved and not paid out yet"};
        for (int i = 0; i < steps.length; i++) {
            String step = steps[i];
            List<Asked> in = all.stream().filter(x -> x.step().equals(step)).toList();
            if (in.isEmpty()) {
                continue;
            }
            int k = Math.min(a.rows(), in.size());
            out.list(
                    "waiting_" + step,
                    n(in.size(), "application", "applications") + at + (in.size() == 1 ? " is " : " are ") + words[i]
                            + ", "
                            + money(sum(in, Asked::minor)) + (in.size() > 1 ? " in all" : "")
                            + (k < in.size() ? ". The " + k + " sent in first:" : ":"),
                    in.stream()
                            .limit(k)
                            .map(x -> new Row(
                                    member(x.memberId()) + ": " + money(x.minor())
                                            + (x.sentOn() == null ? "" : ", sent in on " + day(x.sentOn())),
                                    Link.loan(x.loanId())))
                            .toList());
        }
        Asked first = all.stream()
                .max(Comparator.comparingInt(
                        (Asked x) -> x.step().equals("appraised") ? 2 : x.step().equals("submitted") ? 1 : 0))
                .orElseThrow();
        String what = switch (first.step()) {
            case "appraised" -> "Decide on ";
            case "submitted" -> "Have someone appraise ";
            default -> "Check your cash, then pay out ";
        };
        return out.step(what + member(first.memberId()) + "'s application.", Link.loan(first.loanId()))
                .done();
    }

    AskFound cash(Args a) {
        int within = a.days() == null ? 7 : a.days() <= 7 ? 7 : 30;
        LocalDate until = today.plusDays(within);
        Builder out = new Builder();
        long in = sum(records.due(today, until, null), Due::minor);
        List<Asked> approved = records.applications(null).stream()
                .filter(x -> x.step().equals("approved"))
                .toList();
        long loans = sum(approved, Asked::minor);
        Others o = records.others(today.withDayOfMonth(1), today);
        long investors = o == null ? 0 : o.endedMinor() + (within == 7 ? o.next7Minor() : o.next30Minor());
        String by = "by " + day(until);
        List<String> parts = new ArrayList<>();
        if (loans > 0) {
            parts.add(money(loans) + " for " + loans(approved.size()) + " approved and not paid out");
        }
        if (investors > 0) {
            parts.add(money(investors) + " for investments that have ended or end " + by);
        }
        long left = in - loans - investors;
        out.say(
                "cash",
                "If every borrower pays on the day, " + money(in) + " comes in " + by + ". Already promised out: "
                        + (parts.isEmpty() ? "nothing" : list(parts)) + ".",
                Link.to("insights"));
        if (!parts.isEmpty()) {
            out.say(
                    "cash_left",
                    left >= 0
                            ? "If every borrower pays on the day, what comes in " + by
                                    + " covers what is promised out, with " + money(left) + " over."
                            : "Even if every borrower pays on the day, what comes in " + by + " is " + money(-left)
                                    + " short of what is promised out.");
        }
        if (a.amount() != null && a.amount() > 0) {
            long after = left - a.amount();
            out.say(
                    "cash_lend",
                    after >= 0
                            ? "To lend " + money(a.amount()) + " more you could use money that is due " + by
                                    + ", if it is paid: " + money(after) + " would be over after what is promised out."
                            : "To lend " + money(a.amount()) + " more, money that is due " + by
                                    + " is not enough after what is promised out. You would need at least "
                                    + money(-after)
                                    + " in hand already.");
        }
        List<Running> late =
                records.running(null).stream().filter(l -> l.lateMinor() > 0).toList();
        if (!late.isEmpty()) {
            out.say(
                    "cash_late",
                    money(sum(late, Running::lateMinor)) + " on " + loans(late.size())
                            + " is already late, so do not count on every borrower paying on the day.",
                    Link.to("late"));
        }
        out.say(
                "cash_hand",
                "This does not include the cash and bank money you hold now, which the assistant cannot see.");
        return out.step("Count the cash and bank money you hold before you lend.", null)
                .done();
    }

    AskFound savings(Args a) {
        AskWhen w = past(a, "this_month");
        Builder out = new Builder();
        Others o = records.others(w.from(), w.to());
        if (o == null) {
            return out.say(
                            "savings",
                            "You can see only your own loans, so savings and investments are not shown to you.")
                    .done();
        }
        if (o.savings()) {
            out.say(
                    "savings",
                    "You hold " + money(o.savingsMinor()) + " of members' savings"
                            + (w.to().equals(today) ? "" : ", as it stood on " + day(w.to())) + ".");
            out.say(
                    "savings_moves",
                    "Members saved " + money(o.savedMinor()) + " and withdrew " + money(o.withdrawnMinor()) + " "
                            + w.words() + ".");
        } else {
            out.say("savings", "There are no savings accounts in BMS for this business.");
        }
        if (o.investments()) {
            out.say(
                    "invested",
                    "Investors have " + money(o.investedMinor()) + " with you"
                            + (w.to().equals(today) ? "" : ", as it stood on " + day(w.to()))
                            + ", returns not counted.",
                    Link.to("investments"));
            out.say(
                    "invested_soon",
                    o.next30() == 0
                            ? "No investment ends from today to " + day(today.plusDays(30)) + "."
                            : n(o.next30(), "investment ends", "investments end") + " from today to "
                                    + day(today.plusDays(30)) + ", with " + money(o.next30Minor())
                                    + " to pay back or renew.",
                    Link.to("investments"));
            if (o.ended() > 0) {
                out.say(
                        "invested_ended",
                        n(o.ended(), "investment has", "investments have") + " already ended and "
                                + (o.ended() == 1 ? "is" : "are") + " not paid back or renewed: "
                                + money(o.endedMinor())
                                + (o.ended() == 1 ? ", since " : ", the first since ") + day(o.endedFirst()) + ".",
                        Link.to("investments"));
                out.step("Pay back or renew the investments that have ended.", Link.to("investments"));
            }
        } else {
            out.say("invested", "There are no investors' investments in BMS for this business.");
        }
        return out.done();
    }

    // ---- Income -----------------------------------------------------------------------------------------------------

    private AskFound noReports() {
        return new Builder()
                .say("income", "You do not have access to income and expenses. Ask your manager.")
                .done();
    }

    /** The points of How my lending is doing ({@link ExplainMenu}, ADR-212), each with the reasons that moved it. */
    AskFound income(Args a) {
        if (!holds.test(LendingPerformance.PERMISSION)) {
            return noReports();
        }
        AskWhen w = past(a, "this_month");
        PeriodFacts f = performance.facts(w.from(), w.to(), scopeOf(a));
        Builder out = new Builder();
        Link link = Link.to("performance");
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        Figures now = f.now();
        out.say(
                "net",
                (now.netMinor() < 0
                                ? "You made a loss of " + money(-now.netMinor())
                                : "Your net income was " + money(now.netMinor()))
                        + at + " " + w.words() + ": " + money(now.grossMinor()) + " from interest, fees and penalties"
                        + (now.recoveredMinor() == 0
                                ? ""
                                : ", plus " + money(now.recoveredMinor()) + " got back on written off loans")
                        + (now.expensesMinor() == 0
                                ? ", with no expenses recorded" + (at.isEmpty() ? "" : " for this branch")
                                : ", less " + money(now.expensesMinor()) + " of expenses")
                        + (now.writtenOffMinor() == 0
                                ? ""
                                : " and less " + money(now.writtenOffMinor()) + " of loans written off")
                        + ".",
                link);
        String against = AskWhen.span(f.beforeFrom(), f.beforeTo(), today);
        if (!comparable(f.beforeFrom())) {
            tooEarly(out, "change", new LocalDate[] {f.beforeFrom(), f.beforeTo()});
        } else {
            changes(out, f, w, against, at, link);
        }
        List<LendingPerformance.ExpenseKind> kinds =
                f.expenseKinds().stream().filter(k -> k.amountMinor() > 0).toList();
        if (!kinds.isEmpty()) {
            int k = Math.min(a.rows(), kinds.size());
            out.list(
                    "expenses",
                    "Your expenses" + at + " " + w.words()
                            + (k < kinds.size() ? ", the " + k + " largest kinds of " + kinds.size() : "") + ":",
                    "Your expenses" + (k < kinds.size() ? ", the " + k + " largest kinds of " + kinds.size() : "")
                            + ":",
                    kinds.stream()
                            .limit(k)
                            .map(x -> new Row(typed.apply(x.name()) + ": " + money(x.amountMinor()), null))
                            .toList());
        }
        if (now.expensesMinor() == 0) {
            out.say(
                    "expenses",
                    "No expense is recorded" + at + " " + w.words()
                            + ", so net income looks higher than it is if you spent any.",
                    link);
        }
        if (now.expensesMinor() > f.before().expensesMinor()) {
            out.step("Go through the expenses and see which ones you can bring down.", link);
        } else if (f.arrearsNowMinor() > 0) {
            out.step("Call the borrowers who are late, the largest amounts first.", Link.to("late"));
        }
        return out.done();
    }

    private void changes(Builder out, PeriodFacts f, AskWhen w, String against, String at, Link link) {
        ExplainMenu menu = new ExplainMenu(f);
        String days = "Comparing " + AskWhen.span(w.from(), w.to(), today) + " with " + against + at + ": ";
        for (ExplainMenu.Point p : menu.points().values()) {
            // The reasons of net income already tell a change of income that has the same first reason.
            ExplainMenu.Point net = menu.points().get(ExplainMenu.OPENS);
            if (p.code().equals("income")
                    && !p.reasons().isEmpty()
                    && net.reasons().stream()
                            .limit(ExplainMenu.REASONS)
                            .anyMatch(
                                    r -> r.code().equals(p.reasons().getFirst().code()))) {
                continue;
            }
            // Late money and officers have lookups of their own, which name their days and their fair rule.
            if (p.officer() != null || p.code().equals("arrears")) {
                continue;
            }
            ExplainMenu.Pick pick = new ExplainMenu.Pick(
                    p.code(),
                    p.reasons().stream()
                            .limit(ExplainMenu.REASONS)
                            .map(ExplainMenu.Reason::code)
                            .toList(),
                    ExplainMenu.NONE);
            String said = menu.sentences(List.of(pick), id -> "").getFirst();
            String top = f.expenseKinds().isEmpty()
                    ? null
                    : f.expenseKinds().getFirst().name();
            if (p.code().equals("expenses") && top != null) {
                // The name of a kind of expense is what the business typed: a token, as everywhere else.
                said = said.replace(
                        "The largest kind was " + top + ",", "The largest kind was " + typed.apply(top) + ",");
            }
            String change = Character.toLowerCase(said.charAt(0)) + said.substring(1);
            out.say("change_" + p.code(), days + change, said, "change_", link);
        }
    }

    private static final Map<String, String> MEASURES = Map.of(
            "net_income", "net income",
            "income", "income from interest, fees and penalties",
            "collected", "money paid by borrowers",
            "lent", "money lent out",
            "expenses", "expenses");

    AskFound months(Args a) {
        if (!holds.test(LendingPerformance.PERMISSION)) {
            return noReports();
        }
        String measure = a.measure() == null ? "net_income" : a.measure();
        String name = MEASURES.get(measure);
        if (name == null) {
            throw new Unusable("measure is one of " + String.join(", ", MEASURES.keySet()) + ".");
        }
        ToLongFunction<Figures> of = switch (measure) {
            case "income" -> Figures::grossMinor;
            case "collected" -> Figures::collectedMinor;
            case "lent" -> Figures::disbursedMinor;
            case "expenses" -> Figures::expensesMinor;
            default -> Figures::netMinor;
        };
        Builder out = new Builder();
        Link link = Link.to("performance");
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        int count = Math.clamp(a.months() == null ? 6 : a.months(), 2, 12);
        List<MonthFigures> found = performance.months(count + 1, scopeOf(a));
        List<MonthFigures> held = found.stream()
                .filter(m -> comparable(m.from()) || m.from().equals(today.withDayOfMonth(1)))
                .toList();
        List<MonthFigures> full = held.stream()
                .filter(m -> !m.from().equals(today.withDayOfMonth(1)))
                .toList();
        if (full.size() >= 2) {
            long most = full.stream()
                    .mapToLong(m -> of.applyAsLong(m.figures()))
                    .max()
                    .orElseThrow();
            long least = full.stream()
                    .mapToLong(m -> of.applyAsLong(m.figures()))
                    .min()
                    .orElseThrow();
            String span = "Of the " + full.size() + " full months from "
                    + AskWhen.month(full.getFirst().from()) + " to "
                    + AskWhen.month(full.getLast().from()) + ", ";
            if (most == least) {
                out.say("months_most", span + name + at + " was the same in each, " + result(most) + ".", link);
            } else {
                thirds(out, name + at, full, of, link);
                extreme(out, "months_most", span, name + at, "highest", full, of, most, link);
                extreme(out, "months_least", span, name + at, "lowest", full, of, least, link);
            }
        } else {
            out.say(
                    "months_most",
                    "There are not enough full months to compare: "
                            + (reach.completeSince() == null
                                    ? "no loan is recorded yet."
                                    : "BMS has held the whole loan book only since " + day(reach.completeSince())
                                            + "."));
        }
        out.list(
                "months_all",
                Character.toUpperCase(name.charAt(0)) + name.substring(1) + at + ", month by month:",
                held.stream()
                        .map(m -> new Row(
                                AskWhen.month(m.from())
                                        + (m.from().equals(today.withDayOfMonth(1)) ? " so far" : "") + ": "
                                        + result(of.applyAsLong(m.figures())),
                                null))
                        .toList());
        return out.done();
    }

    private String result(long minor) {
        return minor < 0 ? "a loss of " + money(-minor) : money(minor);
    }

    /** The last three full months against the three before them: whether it grows, without one odd month deciding. */
    private void thirds(Builder out, String name, List<MonthFigures> full, ToLongFunction<Figures> of, Link link) {
        int k = full.size();
        if (k < 6) {
            return;
        }
        long now = full.subList(k - 3, k).stream()
                .mapToLong(m -> of.applyAsLong(m.figures()))
                .sum();
        long was = full.subList(k - 6, k - 3).stream()
                .mapToLong(m -> of.applyAsLong(m.figures()))
                .sum();
        String names = AskWhen.month(full.get(k - 3).from()) + " to "
                + AskWhen.month(full.get(k - 1).from());
        String earlier = "the three months before";
        out.say(
                "months_trend",
                Character.toUpperCase(name.charAt(0)) + name.substring(1) + " over the last three full months, " + names
                        + ", was "
                        + result(now) + " in all, "
                        + (now == was
                                ? "the same as in " + earlier + "."
                                : money(Math.abs(now - was)) + (now > was ? " more" : " less") + " than in " + earlier
                                        + " (" + result(was) + ")."),
                link);
    }

    private void extreme(
            Builder out,
            String about,
            String span,
            String name,
            String word,
            List<MonthFigures> full,
            ToLongFunction<Figures> of,
            long value,
            Link link) {
        List<String> which = full.stream()
                .filter(m -> of.applyAsLong(m.figures()) == value)
                .map(m -> AskWhen.month(m.from()))
                .toList();
        out.say(about, span + name + " was " + word + " in " + list(which) + ", " + result(value) + ".", link);
    }

    // ---- The whole business -----------------------------------------------------------------------------------------

    AskFound overview(Args a) {
        Builder out = new Builder();
        List<Running> all = records.running(a.branch());
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        Args here = new Args(null, null, null, a.branch(), null, null, null, 3, null, null, null, null);
        if (all.isEmpty()) {
            out.say("size", "There is no running loan" + at + " now.");
        } else {
            long borrowers = all.stream().map(Running::memberId).distinct().count();
            out.say(
                    "size",
                    n(borrowers, "borrower", "borrowers") + at + (borrowers == 1 ? " owes" : " owe") + " you "
                            + money(sum(all, Running::owedMinor)) + " on " + loans(all.size()) + ".",
                    Link.to("loans"));
        }
        Set<String> wanted = new HashSet<>(Set.of("late", "late_change", "late_most"));
        AskFound late = late(here);
        take(out, late, wanted);
        late.lines().stream()
                .filter(l -> l.about().equals("late_call"))
                .forEach(l -> out.list(l.about(), l.text(), l.rows()));
        take(out, received(here), new HashSet<>(Set.of("paid")));
        if (holds.test(LendingPerformance.PERMISSION)) {
            take(out, income(here), new HashSet<>(Set.of("net", "change_net_income")));
        }
        take(out, given(here), new HashSet<>(Set.of("lent")));
        due(new Args("today", null, null, a.branch(), null, null, null, 3, null, null, null, null)).lines().stream()
                .filter(l -> l.about().equals("due"))
                .forEach(l -> out.say("due_today", l.text(), l.link()));
        take(out, due(here), new HashSet<>(Set.of("due")));
        take(out, applications(here), new HashSet<>(Set.of("waiting")));
        Others o = reach.ownLoans() || a.branch() != null ? null : records.others(today, today);
        if (o != null && o.ended() > 0) {
            take(
                    out,
                    savings(new Args("today", null, null, null, null, null, null, null, null, null, null, null)),
                    new HashSet<>(Set.of("invested_ended")));
        }
        late.steps().forEach(s -> out.step(s.text(), s.link()));
        return out.done();
    }

    /** The first line about each of the things wanted. */
    private static void take(Builder out, AskFound from, Set<String> wanted) {
        from.lines().stream()
                .filter(l -> l.rows().isEmpty() && wanted.remove(l.about()))
                .forEach(l -> out.say(l.about(), l.text(), l.brief(), l.after(), l.link()));
    }

    AskFound watched() {
        Builder out = new Builder();
        if (!holds.test(LoanWatchFindings.PERMISSION)) {
            return out.say("watch", "You do not have access to Loans to watch. Ask your manager.")
                    .done();
        }
        List<LoanWatchFindings.Told> told = watch.forCaller(6);
        if (told.isEmpty()) {
            return out.say("watch", "The checks of Loans to watch found nothing unusual today.")
                    .done();
        }
        for (LoanWatchFindings.Told t : told) {
            String text = coded(t.sentence());
            Link link = "loan".equals(t.linkKind())
                    ? Link.loan(t.linkId())
                    : "member".equals(t.linkKind()) ? new Link("member", t.linkId()) : Link.to("insights");
            out.say("watch_" + t.kind() + "_" + Objects.toString(t.linkId(), text), text, link);
            if (t.nextStep() != null) {
                String step = t.nextStep().replaceFirst("^Next: ", "");
                out.step(Character.toUpperCase(step.charAt(0)) + step.substring(1), link);
            }
        }
        return out.done();
    }

    /** The tokens of Loans to watch, <code>{o:...}</code>, as this assistant's own. */
    static String coded(String sentence) {
        return sentence.replaceAll("\\{([olmpb]):", "{$1:")
                .replace("{o:", "{O:")
                .replace("{l:", "{L:")
                .replace("{m:", "{M:")
                .replace("{p:", "{P:")
                .replace("{b:", "{B:");
    }
}
