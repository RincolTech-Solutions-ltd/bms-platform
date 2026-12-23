package com.rincoltech.bms.lending.advisor.internal;

import static com.rincoltech.bms.lending.advisor.internal.AskFound.token;

import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Builder;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Cover;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Line;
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
import com.rincoltech.bms.lending.insights.LoanRecords.Habit;
import com.rincoltech.bms.lending.insights.LoanRecords.Kept;
import com.rincoltech.bms.lending.insights.LoanRecords.Lent;
import com.rincoltech.bms.lending.insights.LoanRecords.Others;
import com.rincoltech.bms.lending.insights.LoanRecords.Paid;
import com.rincoltech.bms.lending.insights.LoanRecords.PaidLoan;
import com.rincoltech.bms.lending.insights.LoanRecords.Promise;
import com.rincoltech.bms.lending.insights.LoanRecords.Reach;
import com.rincoltech.bms.lending.insights.LoanRecords.Running;
import com.rincoltech.bms.lending.insights.LoanRecords.Settled;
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
 * The assistant's lookups (issue #1393, ADR-220): thin, read-only wrappers over the lending services, run as the signed-in person.
 * Each reads, counts, ranks and compares here and answers with whole sentences, so nothing a model says is ever a figure, a
 * name, a direction or a cause of its own.
 *
 * <p>Rules every sentence keeps, which {@code AskLookupsTest} reads back against made-up businesses:
 *
 * <ul>
 *   <li>It is true by itself, whichever others stand round it: it names its days, its branch and its person.
 *   <li>It says no more than the records hold: each lookup begins with its {@link Cover}, which says what part of the business this
 *       person sees and from which day BMS held the whole book, and the cover goes into the sentence.
 *   <li>Today is not over: what was paid today is told, and what is unpaid is counted from the balance now.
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

    /** What a lookup may be asked; one that it does not use is refused ({@link AskPrompt#refuseUnused}). */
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
    private final UUID chosen;
    private final LocalDate today;

    AskLookups(
            LoanRecords records,
            LendingPerformance performance,
            LoanWatchFindings watch,
            Predicate<String> holds,
            Function<String, String> typed) {
        this(records, performance, watch, holds, typed, null);
    }

    /**
     * @param holds whether the person holds a permission somewhere
     * @param typed the token of a word the business typed ({@link AskCodes#type})
     * @param chosen the branch chosen at the top of the screen, which a question is about unless it says otherwise; null for all
     */
    AskLookups(
            LoanRecords records,
            LendingPerformance performance,
            LoanWatchFindings watch,
            Predicate<String> holds,
            Function<String, String> typed,
            UUID chosen) {
        this.records = records;
        this.performance = performance;
        this.watch = watch;
        this.holds = holds;
        this.typed = typed;
        this.reach = records.reach();
        // Where there is one branch only, its name adds nothing.
        this.chosen = chosen != null
                        && reach.branches().size() > 1
                        && reach.branches().containsKey(chosen)
                ? chosen
                : null;
        this.today = reach.today();
    }

    Reach reach() {
        return reach;
    }

    /** The branch on the screen, or null for all. */
    UUID chosen() {
        return chosen;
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

    /** How a list says what it leaves out: "The 5 with the most late money, out of 12 borrowers who are late:". */
    private static String top(int shown, int all, String of, String what) {
        return shown < all
                ? "The " + shown + " with " + what + ", out of " + of + ":"
                : "The " + of + ", " + what + " first:";
    }

    // ---- What the records cannot see --------------------------------------------------------------------------------

    /** The part of the business this person sees; nothing when the answer names its branch, or they see all of it. */
    private String place(Args a) {
        if (reach.everything()) {
            return all(a);
        }
        if (reach.ownLoans()) {
            return "among the loans you can see";
        }
        return a.branch() != null ? null : in(reach.places(), reach.branches().keySet());
    }

    /** With one branch on the screen, what is told of every branch says so. */
    private String all(Args a) {
        return chosen != null && a.branch() == null ? "in all your branches" : null;
    }

    private static String in(int places, java.util.Collection<UUID> open) {
        return places == 1 && open.size() == 1
                ? "at " + token('B', open.iterator().next())
                : "in the branches you can see";
    }

    /** Figures of {@link LendingPerformance} follow a permission of their own. */
    private String place(List<UUID> scope, Args a) {
        return scope == null ? all(a) : a.branch() != null ? null : in(scope.size(), scope);
    }

    /** The one branch a lookup counts: the one it was asked about, or the only one this person sees. */
    private UUID counted(Args a) {
        return a.branch() != null
                ? a.branch()
                : reach.everything() ? null : only(reach.branches().keySet());
    }

    private static UUID only(java.util.Collection<UUID> branches) {
        return branches.size() == 1 ? branches.iterator().next() : null;
    }

    private static UUID counted(List<UUID> scope, Args a) {
        return a.branch() != null ? a.branch() : scope == null ? null : only(scope);
    }

    /** The cover of what is so now. */
    private Cover now(Args a) {
        return new Cover(place(a), null, counted(a));
    }

    /** The cover of days that are over: before {@code completeSince} the book was on paper, and some of it may never be here. */
    private Cover since(LocalDate from, String place, UUID branch) {
        return new Cover(
                place,
                comparable(from)
                        ? null
                        : reach.completeSince() == null
                                ? "There is no loan in BMS yet."
                                : "Your full records start only on " + day(reach.completeSince()) + ".",
                branch);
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
        UUID loan;
        long loanMinor = -1;
        /** The last payment on the loans counted here; the person may have paid on another since. */
        LocalDate paidOn;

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

    private static LocalDate later(LocalDate a, LocalDate b) {
        return a == null || (b != null && b.isAfter(a)) ? b : a;
    }

    private static final Comparator<Person> LARGEST =
            Comparator.comparingLong((Person p) -> p.minor).reversed().thenComparing(p -> p.id.toString());

    private static List<Person> people(List<Running> loans, ToLongFunction<Running> amount, LocalDate today) {
        Map<UUID, Person> by = new LinkedHashMap<>();
        for (Running l : loans) {
            Person p = by.computeIfAbsent(l.memberId(), Person::new);
            p.add(l.loanId(), amount.applyAsLong(l));
            p.paidOn = later(p.paidOn, l.lastPaidOn());
            p.days = Math.max(p.days, l.daysLate(today));
        }
        return by.values().stream().sorted(LARGEST).toList();
    }

    // ---- Late loans -------------------------------------------------------------------------------------------------

    AskFound late(Args a) {
        Builder out = new Builder(now(a));
        List<Running> all = running(a);
        List<Running> late = all.stream().filter(l -> l.lateMinor() > 0).toList();
        String at = at(a);
        if (all.isEmpty()) {
            String place = a.branch() == null ? "" : " at " + token('B', a.branch());
            return out.say(
                            "late",
                            a.officer() == null
                                    ? "There is no running loan" + place + " now, so none is late."
                                    : token('O', a.officer()) + " has no running loan" + place
                                            + " now, so none is late.")
                    .done();
        }
        if (late.isEmpty()) {
            return out.say(
                            "late",
                            "No loan" + at + " is late: "
                                    + (all.size() == 1
                                            ? "the 1 running loan is"
                                            : (all.size() == 2 ? "both" : "all " + all.size()) + " running loans are")
                                    + " paid up to yesterday.",
                            Link.to("loans"))
                    .done();
        }
        long minor = sum(late, Running::lateMinor);
        List<Person> who = people(late, Running::lateMinor, today);
        boolean every = late.size() == all.size();
        String count = every
                ? (all.size() == 1
                        ? "Your 1 running loan" + at + " is late"
                        : (all.size() == 2 ? "Both" : "All " + all.size()) + " running loans" + at + " are late")
                : late.size() + " of your " + all.size() + " running loans" + at + (late.size() == 1 ? " is" : " are")
                        + " late";
        long owed = sum(all, Running::owedMinor);
        out.say(
                "late",
                count + ": " + money(minor) + ", or " + share(minor, owed) + " of what is owed on "
                        + (all.size() == 1 ? "it." : every ? "them." : "the " + all.size() + "."),
                Link.late(a.branch(), a.officer()));
        out.figure(money(minor) + " late");
        out.say(
                "late",
                "Not everyone has paid" + at + ": "
                        + (every
                                ? "every running loan is late"
                                : late.size() + " of your " + all.size() + " running loans "
                                        + (late.size() == 1 ? "is" : "are") + " late")
                        + ", " + money(minor) + " in all.",
                Link.late(a.branch(), a.officer()));
        out.figure(money(minor) + " late");
        most(
                out,
                "late_most",
                who,
                "has the most late money" + at,
                "have the most late money" + at,
                minor,
                at.isEmpty() ? "all late money" : "the late money" + at);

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
                    top(k, ranked.size(), of, byDays ? "the longest delay" : "the most late money"),
                    ranked.stream().limit(k).map(this::lateRow).toList());
        }
        ages(out, late, at);
        long fresh = late.stream().filter(l -> l.daysLate(today) <= 7).count();
        if (fresh > 0 && fresh < late.size()) {
            long freshMinor =
                    sum(late.stream().filter(l -> l.daysLate(today) <= 7).toList(), Running::lateMinor);
            out.say(
                    "late_new",
                    loans(fresh) + at + " became late in the last 7 days, with " + money(freshMinor) + " unpaid.");
        }
        monthAgo(out, a, minor);
        // Whole people, with all they are late with: the amount and the day told of one person are then of the same
        // loans.
        List<Person> callable = who.stream().filter(p -> p.days <= VERY_LATE).toList();
        List<Person> call = callable.isEmpty() ? who : callable;
        int c = Math.min(a.rows(), call.size());
        Map<UUID, LocalDate> last = lastPaid(all);
        out.list(
                "late_call",
                (c == 1 ? "Call first" + at : "Call these first" + at + ", the most late money on top")
                        + (callable.isEmpty() || callable.size() == who.size()
                                ? ":"
                                : " (those more than 90 days late are left out):"),
                call.stream().limit(c).map(p -> callRow(p, last)).toList());
        Person first = call.getFirst();
        say(out, first);
        out.step("Call " + member(first.id) + " today and agree a day to pay.", Link.loan(first.loan));
        long old = late.stream().filter(l -> l.daysLate(today) > VERY_LATE).count();
        if (old > 0) {
            out.step(
                    old == 1
                            ? "Decide what to do with the loan that is more than 90 days late."
                            : "Decide what to do with each of the " + loans(old) + " more than 90 days late.",
                    Link.late(a.branch(), a.officer()));
        }
        return out.done();
    }

    private String delay(Person p) {
        // The amount fell due on many days: only its oldest part is that late.
        return money(p.minor) + " late" + p.on() + ", the oldest by " + days(p.days);
    }

    private Row lateRow(Person p) {
        return new Row(member(p.id) + ": " + delay(p), Link.loan(p.loan));
    }

    /** @param last the day each borrower last paid on any loan, finished ones too: what is told of a person is of all their loans */
    private Row callRow(Person p, Map<UUID, LocalDate> last) {
        LocalDate paid = last.get(p.id);
        String it = p.loans > 1 ? "them" : "it";
        String said;
        if (paid == null) {
            said = "nothing paid on " + it + " yet";
        } else if (!paid.equals(p.paidOn)) {
            // The last payment was on another loan: without saying so this would deny what the list of who has not paid
            // tells.
            said = (p.paidOn == null ? "nothing paid on " + it + " yet" : "last paid on " + it + " on " + day(p.paidOn))
                    + (paid.equals(today)
                            ? "; paid some today on another loan"
                            : "; last paid on " + day(paid) + " on another loan");
        } else {
            said = paid.equals(today) ? "paid some today" : "last paid on " + day(paid);
        }
        return new Row(member(p.id) + ": " + delay(p) + ", " + said, Link.loan(p.loan));
    }

    private Map<UUID, LocalDate> lastPaid(List<Running> running) {
        Map<UUID, LocalDate> out = new LinkedHashMap<>();
        records.paid(today.minusYears(2), today, null)
                .forEach(p -> out.merge(p.memberId(), p.lastOn(), (x, y) -> x.isAfter(y) ? x : y));
        // Older than two years, but on a loan that still runs.
        running.stream()
                .filter(l -> l.lastPaidOn() != null)
                .forEach(l -> out.merge(l.memberId(), l.lastPaidOn(), (x, y) -> x.isAfter(y) ? x : y));
        return out;
    }

    /**
     * Words the owner may use on the phone, or copy and send. They tell the borrower what is late, so they are of all their late
     * loans, whichever officer or branch was asked about; to somebody who may not see all of them they name no sum.
     */
    private void say(Builder out, Person p) {
        List<Running> theirs = records.running(null).stream()
                .filter(l -> l.memberId().equals(p.id) && l.lateMinor() > 0)
                .toList();
        String late;
        if (reach.everything()) {
            LocalDate oldest = theirs.stream()
                    .map(Running::oldestUnpaid)
                    .min(Comparator.naturalOrder())
                    .orElseThrow();
            late = money(sum(theirs, Running::lateMinor)) + " on your " + (theirs.size() > 1 ? "loans" : "loan")
                    + " is late, and the first of it was due on " + day(oldest) + ".";
        } else {
            late = "You are late with a loan payment.";
        }
        // The name is in the words themselves: copied alone, they still say whose debt it is. A person who may
        // not read the name gets "Member 12", and nobody is greeted as that.
        String name = records.names(List.of(p.id)).get(p.id);
        boolean named = name != null && !name.matches("Member \\S*\\d\\S*");
        out.plain(
                "late_say",
                "You could say to " + member(p.id) + ": \"Good day" + (named ? ", " + member(p.id) : "") + ". " + late
                        + " Which day this week can you pay, and how much?\"",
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
                rows.add(new Row(
                        names[i] + ": " + loans(in.size()) + ", with " + money(sum(in, Running::lateMinor))
                                + " late on " + (in.size() == 1 ? "it" : "them"),
                        null));
            }
        }
        if (rows.size() > 1) {
            out.list("late_age", "The late loans" + at + ", by how late the oldest part of each is:", rows);
        } else {
            int worst = late.stream().mapToInt(l -> l.daysLate(today)).max().orElse(0);
            out.say("late_age", "The longest any loan" + at + " has been late is " + days(worst) + ".");
        }
    }

    /** Late money today against the same day of last month, from the nightly record; both days are named. */
    private void monthAgo(Builder out, Args a, long late) {
        if (a.officer() != null || !holds.test(LendingPerformance.PERMISSION) || reach.ownLoans()) {
            return;
        }
        LocalDate first = today.withDayOfMonth(1);
        LocalDate then = before(first, today)[1];
        if (!comparable(then)) {
            return;
        }
        PeriodFacts f = performance.facts(first, today, scopeOf(a));
        // The two may be open to this person in different branches: then they are not compared.
        if (f.arrearsBeforeEndMinor() == null || !f.beforeTo().equals(then) || f.arrearsNowMinor() != late) {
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
        out.figure(money(now) + " late");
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
            out.say(about, level.size() + " borrowers " + have + ", " + money(top.minor) + " each.");
        }
    }

    // ---- Who owes ---------------------------------------------------------------------------------------------------

    AskFound owes(Args a) {
        Builder out = new Builder(now(a));
        List<Running> all = running(a);
        String at = at(a);
        if (all.isEmpty()) {
            return out.say("owed", "Nobody" + at + " owes you anything on a loan now.")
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
        out.figure(money(owed) + " owed to you");
        most(out, "owed_most", who, "owes you the most" + at, "owe you the most" + at, owed, "everything owed" + at);
        int k = Math.min(a.rows(), who.size());
        Map<UUID, Long> lateBy = all.stream()
                .collect(Collectors.groupingBy(Running::memberId, Collectors.summingLong(Running::lateMinor)));
        if (who.size() > 1) {
            out.list(
                    "owed_who",
                    top(k, who.size(), n(who.size(), "borrower", "borrowers") + at, "the most to pay"),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(
                                    member(p.id) + ": " + money(p.minor) + p.on()
                                            + (lateBy.get(p.id) == 0
                                                    ? ", not late"
                                                    : ", " + money(lateBy.get(p.id)) + " of it late"),
                                    Link.loan(p.loan)))
                            .toList());
            if (who.size() > 10) {
                long ten = who.stream().limit(10).mapToLong(p -> p.minor).sum();
                out.say(
                        "owed_top",
                        "The 10 borrowers" + at + " who owe the most hold " + share(ten, owed) + " of everything owed"
                                + at + ".");
            }
        }
        out.say(
                "owed_late",
                late == 0
                        ? "None of the " + money(owed) + " owed" + at + " is late."
                        : money(late) + " of the " + money(owed) + " owed" + at + " is late.");
        Person first = who.getFirst();
        out.step("Look at " + member(first.id) + "'s loan and the days it falls due.", Link.loan(first.loan));
        return out.done();
    }

    // ---- What falls due ---------------------------------------------------------------------------------------------

    AskFound due(Args a) {
        return due(a, false);
    }

    /** @param brief one fact a sentence: what is paid already of these days is left out */
    private AskFound due(Args a, boolean brief) {
        AskWhen w =
                AskWhen.ahead(a.when() == null && a.from() == null ? "next_7_days" : a.when(), a.from(), a.to(), today);
        if (w == null) {
            throw new Unusable("These days are over or cannot be read. For days that are over use payments_received.");
        }
        Builder out = new Builder(now(a));
        String at = at(a);
        List<Running> all = running(a);
        List<Due> due = due(w.from(), w.to(), a, all);
        // Paid already, today or before its day: without it a day that is half paid would read as a small day.
        long paid = records.settled(w.from(), w.to(), a.branch()).stream()
                .filter(x -> a.officer() == null || a.officer().equals(x.officerId()))
                .mapToLong(Settled::minor)
                .sum();
        List<Running> late = all.stream().filter(l -> l.lateMinor() > 0).toList();
        long minor = sum(due, Due::minor);
        if (due.isEmpty()) {
            out.say(
                    "due",
                    paid > 0
                            ? "Everything due" + at + " " + w.words() + " is already paid: " + money(paid) + "."
                            : "Nothing is due from borrowers" + at + " " + w.words() + ".");
            if (paid > 0) {
                out.figure(money(paid) + " paid");
            }
            all.stream()
                    .filter(l -> l.nextDue() != null && l.nextDue().isAfter(w.to()))
                    .min(Comparator.comparing(Running::nextDue))
                    .ifPresent(l -> out.say(
                            "due_next",
                            "After that, the next payment" + at + " is due on " + weekday(l.nextDue()) + "."));
        } else {
            Set<UUID> loans = due.stream().map(Due::loanId).collect(Collectors.toSet());
            out.say(
                    "due",
                    money(minor) + (paid > 0 ? " is still to come" : " is due") + " from borrowers" + at + " "
                            + w.words()
                            + ", on " + loans(loans.size()) + "."
                            + (paid > 0 && !brief ? " " + money(paid) + " due then is already paid." : ""),
                    Link.to("insights"));
            out.figure(money(minor) + (paid > 0 ? " still to come" : " due"));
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
                                    "the most to pay"),
                    who.size() == 1
                            ? "It is due from:"
                            : top(k, who.size(), who.size() + " borrowers", "the most to pay then"),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(
                                    member(p.id) + ": " + money(p.minor)
                                            + (w.from().equals(w.to()) ? "" : ", ")
                                            + (w.from().equals(w.to())
                                                    ? ""
                                                    : on.get(p.id).size() == 1
                                                            ? "on "
                                                                    + day(on.get(p.id)
                                                                            .iterator()
                                                                            .next())
                                                            : "on "
                                                                    + on.get(p.id)
                                                                            .size() + " days"),
                                    Link.loan(p.loan)))
                            .toList());
            if (!w.from().equals(w.to())) {
                heaviest(out, due, at, w);
            }
            Set<UUID> lateLoans = late.stream().map(Running::loanId).collect(Collectors.toSet());
            long already = loans.stream().filter(lateLoans::contains).count();
            if (already > 0) {
                String some = already == loans.size() ? "Every loan" : already + " of the " + loans(loans.size());
                out.say(
                        "due_already",
                        some + " with money due" + at + " " + w.words()
                                + (already == 1 || already == loans.size() ? " is" : " are") + " late already.",
                        some + " with money due then" + (already == 1 || already == loans.size() ? " is" : " are")
                                + " late already.",
                        null);
            }
            out.step("Remind " + member(who.getFirst().id) + " to pay.", Link.loan(who.getFirst().loan));
        }
        if (!late.isEmpty()) {
            long lateMinor = sum(late, Running::lateMinor);
            out.say(
                    "due_late",
                    money(lateMinor) + at + " is already late from earlier days, on " + loans(late.size()) + ".",
                    Link.late(a.branch(), a.officer()));
            out.figure(money(lateMinor) + " late");
            if (minor > 0) {
                out.say(
                        "due_both",
                        "With the late money, there is " + money(minor + lateMinor) + " to collect" + at + " "
                                + w.words() + ".",
                        "With the late money, that makes " + money(minor + lateMinor) + " to collect.",
                        "due",
                        null);
                out.figure(money(minor + lateMinor) + " to collect");
            }
        }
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
                            "The next payment" + at + " is " + money(sum(on, Running::nextMinor)) + ", due "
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
        return out.done();
    }

    /** What is unpaid of those days on the loans the question is about. */
    private List<Due> due(LocalDate from, LocalDate to, Args a, List<Running> of) {
        Set<UUID> mine = of.stream().map(Running::loanId).collect(Collectors.toSet());
        return records.due(from, to, a.branch()).stream()
                .filter(d -> mine.contains(d.loanId()))
                .toList();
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
                    "The biggest day" + at + " " + w.words() + " is " + weekday(top.getFirst()) + ", with "
                            + money(most) + " to come.",
                    "The biggest day is " + weekday(top.getFirst()) + ", with " + money(most) + ".",
                    null);
        }
    }

    private String weekday(LocalDate d) {
        return d.getDayOfWeek().getDisplayName(java.time.format.TextStyle.FULL, Locale.UK) + " " + day(d);
    }

    // ---- What came in and went out ----------------------------------------------------------------------------------

    AskFound received(Args a) {
        AskWhen w = past(a, "this_month");
        Builder out = new Builder(since(w.from(), place(a), counted(a)));
        String at = at(a);
        List<Paid> paid = paid(w.from(), w.to(), a);
        long minor = sum(paid, Paid::minor);
        LocalDate[] b = before(w.from(), w.to());
        // A day that is not over is not set against a whole one.
        boolean over = !w.from().equals(today);
        out.say(
                "paid",
                (paid.isEmpty()
                                ? "No payment from borrowers" + at + " is recorded " + w.words() + "."
                                : "Borrowers" + at + " paid you " + money(minor) + " " + w.words() + ", on "
                                        + loans(paid.size()) + ".")
                        + (!over || !comparable(w.from())
                                ? ""
                                : comparable(b[0])
                                        ? against(minor, sum(paid(b[0], b[1], a), Paid::minor), b)
                                        : " It is too early to compare: your full records start only on "
                                                + day(reach.completeSince()) + "."),
                Link.to("performance"));
        if (minor > 0) {
            out.figure(money(minor) + " paid to you");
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
                    payers(who.size(), k, at, w.words()),
                    payers(who.size(), k, "", w.brief()),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(
                                    member(p.id) + ": " + money(p.minor)
                                            + (w.from().equals(w.to()) ? "" : ", last on " + day(last.get(p.id))),
                                    Link.loan(p.loan)))
                            .toList());
        }
        unpaid(out, a, w);
        return out.done();
    }

    private static String payers(int all, int shown, String at, String when) {
        return all == 1
                ? "The 1 borrower" + at + " who paid " + when + ":"
                : top(shown, all, all + " borrowers" + at + " who paid " + when, "the most paid");
    }

    /**
     * Loans that still owe money of these days now and have no payment in them. Today is not over, so both the days that fell due
     * and the payments looked for end yesterday; who paid today still stands here when something is left, and is told to have paid.
     */
    private void unpaid(Builder out, Args a, AskWhen w) {
        LocalDate end = w.to().isBefore(today) ? w.to() : today.minusDays(1);
        if (end.isBefore(w.from())) {
            return;
        }
        List<Due> owing = due(w.from(), end, a, running(a));
        Set<UUID> payers = paid(w.from(), end, a).stream().map(Paid::loanId).collect(Collectors.toSet());
        Map<UUID, Person> by = new LinkedHashMap<>();
        owing.stream()
                .filter(d -> !payers.contains(d.loanId()))
                .forEach(d -> by.computeIfAbsent(d.memberId(), Person::new).add(d.loanId(), d.minor()));
        List<Person> who = by.values().stream().sorted(LARGEST).toList();
        String days = AskWhen.span(w.from(), end, today);
        boolean one = w.from().equals(end);
        String those = one ? "that day" : "those days";
        String at = at(a);
        if (who.isEmpty()) {
            out.say(
                    "unpaid",
                    owing.isEmpty()
                            ? "Nothing that fell due " + (one ? "on " : "from ") + days + " is still unpaid" + at + "."
                            : "Every loan" + at + " that still owes money " + (one ? "due on " : "from ") + days
                                    + " had at least one payment " + (one ? "on " : "in ") + those + ".");
            return;
        }
        Set<UUID> silent =
                owing.stream().map(Due::loanId).filter(l -> !payers.contains(l)).collect(Collectors.toSet());
        Map<UUID, Long> now = paid(today, today, a).stream()
                .filter(p -> silent.contains(p.loanId()))
                .collect(Collectors.groupingBy(Paid::memberId, Collectors.summingLong(Paid::minor)));
        // They may have paid in those days on another loan, which the call list tells as their last payment.
        Map<UUID, LocalDate> elsewhere = new LinkedHashMap<>();
        records.paid(w.from(), end, null).stream()
                .filter(p -> !silent.contains(p.loanId()))
                .forEach(p -> elsewhere.merge(p.memberId(), p.lastOn(), AskLookups::later));
        int k = Math.min(a.rows(), who.size());
        out.list(
                "unpaid",
                n(who.size(), "borrower", "borrowers") + at + (who.size() == 1 ? " has" : " have")
                        + " no payment recorded for " + days + ", on a loan that still owes money from " + those
                        + (k < who.size() ? ". The " + k + " with the most:" : ":"),
                who.stream()
                        .limit(k)
                        .map(p -> new Row(
                                member(p.id) + ": " + money(p.minor) + " unpaid from " + those
                                        + (elsewhere.containsKey(p.id)
                                                ? ", paid on another loan on " + day(elsewhere.get(p.id))
                                                : "")
                                        + (now.containsKey(p.id)
                                                ? ", after paying " + money(now.get(p.id)) + " today"
                                                : ""),
                                Link.loan(p.loan)))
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
                            + " is not possible yet: your full records start only on " + day(reach.completeSince())
                            + ".");
        }
    }

    AskFound given(Args a) {
        AskWhen w = past(a, "this_month");
        Builder out = new Builder(since(w.from(), place(a), counted(a)));
        String at = at(a);
        List<Lent> lent = lent(w.from(), w.to(), a);
        long minor = sum(lent, Lent::minor);
        LocalDate[] b = before(w.from(), w.to());
        boolean over = !w.from().equals(today);
        out.say(
                "lent",
                (lent.isEmpty()
                                ? "No loan" + at + " was given out " + w.words() + "."
                                : "You lent out " + money(minor) + at + " " + w.words() + ", in " + loans(lent.size())
                                        + ".")
                        + (over && comparable(b[0]) ? against(minor, sum(lent(b[0], b[1], a), Lent::minor), b) : ""),
                Link.to("performance"));
        if (minor > 0) {
            out.figure(money(minor) + " lent out");
        }
        if (over && !comparable(b[0]) && comparable(w.from())) {
            tooEarly(out, "lent_change", b);
        }
        if (!lent.isEmpty()) {
            Map<UUID, Person> by = new LinkedHashMap<>();
            lent.forEach(l -> by.computeIfAbsent(l.memberId(), Person::new).add(l.loanId(), l.minor()));
            List<Person> who = by.values().stream().sorted(LARGEST).toList();
            int k = Math.min(a.rows(), who.size());
            out.list(
                    "lent_who",
                    takers(who.size(), k, at, w.words()),
                    takers(who.size(), k, "", w.brief()),
                    who.stream()
                            .limit(k)
                            .map(p -> new Row(member(p.id) + ": " + money(p.minor) + p.on(), Link.loan(p.loan)))
                            .toList());
            String average = " was " + money(Math.round((double) minor / lent.size())) + ".";
            out.say(
                    "lent_average",
                    "The average loan given out" + at + " " + w.words() + average,
                    "The average loan " + w.brief() + average,
                    null);
        }
        return out.done();
    }

    private static String takers(int all, int shown, String at, String when) {
        return all == 1
                ? "The 1 borrower" + at + " who got a loan " + when + ":"
                : top(shown, all, all + " borrowers" + at + " who got a loan " + when, "the most lent to them");
    }

    private List<Lent> lent(LocalDate from, LocalDate to, Args a) {
        return records.lent(from, to, a.branch()).stream()
                .filter(p -> a.officer() == null || a.officer().equals(p.officerId()))
                .toList();
    }

    AskFound finished(Args a) {
        AskWhen w = past(a, "last_90_days");
        Builder out = new Builder(since(w.from(), place(a), counted(a)));
        String at = at(a);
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
                n(who.size(), "borrower", "borrowers") + at + (who.size() == 1 ? " has" : " have")
                        + " no loan now, after paying one off " + w.words()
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
        // Of all this person's loans, whatever branch is on the screen.
        Builder out = new Builder(reach.everything() ? Cover.ALL : now(a));
        String who = member(a.member());
        if (s == null) {
            return out.plain("person", "You do not have access to this member's page. Ask your manager.")
                    .done();
        }
        List<Running> loans = s.running();
        UUID open = loans.stream()
                .max(Comparator.comparingLong(Running::owedMinor))
                .map(Running::loanId)
                .orElse(null);
        Link link = open == null ? new Link("member", a.member()) : Link.loan(open);
        long owed = sum(loans, Running::owedMinor);
        long late = sum(loans, Running::lateMinor);
        int daysLate = loans.stream().mapToInt(l -> l.daysLate(today)).max().orElse(0);
        if (loans.isEmpty()) {
            out.say("person", who + " has no running loan now.", link);
        } else {
            out.say(
                    "person",
                    who + " owes you " + money(owed) + (loans.size() == 1 ? "" : " on " + loans(loans.size()))
                            + (late == 0
                                    ? " and is not late."
                                    : (late == owed ? ", all of it late, " : ". " + money(late) + " of it is late, ")
                                            + "the oldest by " + days(daysLate) + "."),
                    link);
            // One fact beside the large amount; what of it is late is in the sentence.
            out.figure(money(owed) + " owed to you");
            for (int i = 0; i < Math.min(3, loans.size()); i++) {
                Running l = loans.get(i);
                String about = "person_loan_" + l.loanId();
                String full = who + " got a loan of " + loan(l);
                if (loans.size() == 1) {
                    out.say(about, full, "The loan is " + loan(l), "person", Link.loan(l.loanId()));
                } else if (i == 0) {
                    out.say(about, full, "One is a loan of " + loan(l), "person", Link.loan(l.loanId()));
                } else {
                    out.say(about, full, "Another is a loan of " + loan(l), "person_loan_", Link.loan(l.loanId()));
                }
            }
            loans.stream()
                    .map(Running::nextDue)
                    .filter(Objects::nonNull)
                    .min(Comparator.naturalOrder())
                    .ifPresent(first -> {
                        List<Running> on = loans.stream()
                                .filter(l -> first.equals(l.nextDue()))
                                .toList();
                        String next = (on.size() == 1 ? " next instalment is " : " next instalments are ")
                                + money(sum(on, Running::nextMinor))
                                + (loans.size() == 1
                                        ? ""
                                        : on.size() == 1
                                                ? " on the loan of "
                                                        + money(on.getFirst().principalMinor())
                                                : " on " + loans(on.size()))
                                + ", due " + (first.equals(today) ? "today" : "on " + day(first)) + ".";
                        out.say("person_next", who + "'s" + next, "The" + next, link);
                    });
        }
        paid(out, who, loans, s);
        String these = loans.size() == 1 ? " on the loan they have now" : " on the loans they have now";
        habit(out, "person_habit", who, s.now(), these);
        habit(out, "person_habit_before", who, s.earlier(), " on other loans");
        // A business that came to BMS lately has older loans on paper: here that is said each time.
        String since = reach.completeSince() == null || reach.completeSince().isBefore(today.minusYears(1))
                ? "."
                : "; your full records start only on " + day(reach.completeSince()) + ".";
        out.say(
                "person_before",
                s.finished() == 0
                        ? "BMS has no loan that " + who + " paid off" + since
                        : who + " has paid off " + loans(s.finished()) + " in BMS, " + money(s.finishedMinor())
                                + " lent in all.",
                s.finished() == 0
                        ? "BMS has no loan that they paid off" + since
                        : "They have paid off " + loans(s.finished()) + " in BMS, " + money(s.finishedMinor())
                                + " lent in all.",
                null);
        if (s.writtenOff() > 0) {
            out.say(
                    "person_lost",
                    loans(s.writtenOff()) + " of " + who + (s.writtenOff() == 1 ? " was" : " were") + " written off.");
        }
        for (Promise p : s.promises().stream().limit(2).toList()) {
            String of = loans.size() < 2
                    ? ""
                    : loans.stream()
                            .filter(l -> l.loanId().equals(p.loanId()))
                            .map(l -> " It is for the loan of " + money(l.principalMinor()) + ".")
                            .findFirst()
                            .orElse("");
            out.say("person_promise", promise(p) + "." + of, Link.loan(p.loanId()));
        }
        if (late > 0) {
            Person p = people(loans.stream().filter(l -> l.lateMinor() > 0).toList(), Running::lateMinor, today)
                    .getFirst();
            say(out, p);
            out.step("Call " + who + " today and agree a day to pay.", Link.loan(p.loan));
        } else {
            out.step("Open " + who + "'s page before you decide on another loan.", link);
        }
        return out.done();
    }

    /**
     * What was paid on the loans that run, each by itself, and then what was paid on others, as others: the last payment of a loan
     * that is closed, told beside one on which nothing is paid, read as a payment on it. What was paid before the business came to BMS
     * may be on paper only, so these tell what is recorded.
     */
    private void paid(Builder out, String who, List<Running> loans, Story s) {
        if (loans.isEmpty() && s.paid().isEmpty()) {
            out.say(
                    "person_paid",
                    "No loan payment from " + who + " is recorded yet.",
                    "No loan payment is recorded yet.",
                    null);
            return;
        }
        Map<UUID, PaidLoan> by = s.paid().stream().collect(Collectors.toMap(PaidLoan::loanId, x -> x));
        if (loans.size() == 1) {
            PaidLoan p = by.get(loans.getFirst().loanId());
            String on = " on the loan they have now";
            out.say(
                    "person_paid",
                    p == null
                            ? "No payment is recorded yet on the loan " + who + " has now."
                            : who + " has paid " + money(p.minor()) + on + last(p) + ".",
                    p == null
                            ? "No payment is recorded yet" + on + "."
                            : "They have paid " + money(p.minor()) + on + last(p) + ".",
                    Link.loan(loans.getFirst().loanId()));
        } else if (!loans.isEmpty()) {
            out.list(
                    "person_paid",
                    "What " + who + " has paid on each loan they have now:",
                    "What they have paid on each loan they have now:",
                    loans.stream()
                            .map(l -> {
                                PaidLoan p = by.get(l.loanId());
                                return new Row(
                                        "The loan of " + money(l.principalMinor())
                                                + (l.lentOn() == null ? "" : " given on " + day(l.lentOn())) + ": "
                                                + (p == null
                                                        ? "no payment recorded yet"
                                                        : money(p.minor()) + " paid" + last(p)),
                                        Link.loan(l.loanId()));
                            })
                            .toList());
        }
        earlier(
                out,
                "person_paid_closed",
                who,
                s,
                "closed",
                s.finished(),
                "other loan, now closed",
                "other loans, now closed");
        earlier(
                out,
                "person_paid_lost",
                who,
                s,
                "written_off",
                s.writtenOff(),
                "loan that was written off",
                "loans that were written off");
        earlier(
                out,
                "person_paid_renewed",
                who,
                s,
                "renewed",
                0,
                "loan that was renewed into another",
                "loans that were renewed into another");
    }

    /** ", the last payment UGX 60,000 on 3 October", or the day alone where it was the only one. */
    private String last(PaidLoan p) {
        return p.lastMinor() == p.minor()
                ? ", on " + day(p.lastOn())
                : ", the last payment " + money(p.lastMinor()) + " on " + day(p.lastOn());
    }

    /** @param count how many such loans there are, those without a payment too; 0 to count the paid ones */
    private void earlier(
            Builder out, String about, String who, Story s, String state, int count, String one, String many) {
        List<PaidLoan> of =
                s.paid().stream().filter(p -> p.state().equals(state)).toList();
        if (of.isEmpty()) {
            return;
        }
        LocalDate last =
                of.stream().map(PaidLoan::lastOn).max(Comparator.naturalOrder()).orElseThrow();
        String name = Math.max(count, of.size()) == 1 ? one : many;
        String paid = ": " + money(sum(of, PaidLoan::minor)) + " paid, the last payment on " + day(last) + ".";
        out.say(
                about,
                who + "'s " + name + paid,
                (name.equals(many)
                                ? Character.toUpperCase(name.charAt(0)) + name.substring(1)
                                : (name.startsWith("other") ? "An" : "A ") + name)
                        + paid,
                null);
    }

    private static void habit(Builder out, String about, String who, Habit h, String on) {
        if (h.paid() + h.unpaid() == 0) {
            return;
        }
        int slow = h.paid() - h.onTime();
        String so = h.paid() == 0
                ? " not fully paid " + (h.unpaid() == 1 ? "" : "any of ") + "the "
                        + n(h.unpaid(), "instalment", "instalments") + " that fell due" + on
                : " paid " + n(h.onTime(), "instalment", "instalments") + " on time and " + (slow == 0 ? "none" : slow)
                        + " late" + on
                        + (h.unpaid() == 0
                                ? ""
                                : ", and " + h.unpaid() + (h.unpaid() == 1 ? " that fell due is" : " that fell due are")
                                        + " not fully paid");
        String end = ", going by BMS.";
        out.say(
                about,
                who + (h.paid() == 0 ? " has" : "") + so + end,
                "They" + (h.paid() == 0 ? " have" : "") + so + end,
                null);
    }

    /** {@code UGX 900,000, given on 3 October, with the last instalment due on 5 January.} */
    private String loan(Running l) {
        return money(l.principalMinor())
                + (l.lentOn() == null ? "" : ", given on " + day(l.lentOn()))
                + (l.lastDue() == null
                        ? "."
                        : l.lastDue().isBefore(today)
                                ? ". The last instalment was due on " + day(l.lastDue()) + "."
                                : ". The last instalment is due on " + day(l.lastDue()) + ".");
    }

    private String promise(Promise p) {
        return member(p.memberId()) + " promised " + money(p.minor())
                + (p.on().isBefore(today)
                        ? " by " + day(p.on()) + ", and the promise is still open"
                        : p.on().equals(today) ? " for today" : " by " + day(p.on()));
    }

    AskFound promises(Args a) {
        String at = at(a);
        AskWhen w = AskWhen.past("last_90_days", null, null, today);
        // The kept and broken ones are of days that are over; the open ones are of now.
        Builder out = new Builder(now(a));
        Set<UUID> mine = running(a).stream().map(Running::loanId).collect(Collectors.toSet());
        List<Promise> all = records.promises(a.branch()).stream()
                .filter(p -> mine.contains(p.loanId()))
                .toList();
        if (all.isEmpty()) {
            out.say("promises", "No open promise to pay" + at + " is recorded.");
        } else {
            long over = all.stream().filter(p -> p.on().isBefore(today)).count();
            long now = all.stream().filter(p -> p.on().equals(today)).count();
            List<String> parts = new ArrayList<>();
            if (over > 0) {
                parts.add(over + (over == 1 ? " is" : " are") + " past the day");
            }
            if (now > 0) {
                parts.add(now + (now == 1 ? " is" : " are") + " for today");
            }
            if (all.size() > over + now) {
                parts.add((all.size() - over - now) + (all.size() - over - now == 1 ? " is" : " are") + " for later");
            }
            out.say(
                    "promises",
                    n(all.size(), "promise to pay", "promises to pay") + at + (all.size() == 1 ? " is" : " are")
                            + " still open, " + money(sum(all, Promise::minor)) + " in all: " + list(parts) + ".");
            int k = Math.min(a.rows(), all.size());
            out.list(
                    "promises_who",
                    k < all.size()
                            ? "The " + k + " open promises" + at + " with the earliest day, out of " + all.size() + ":"
                            : "The open promises" + at + ", earliest day on top:",
                    all.stream()
                            .limit(k)
                            .map(p -> new Row(promise(p), Link.loan(p.loanId())))
                            .toList());
            out.step(
                    "Call " + member(all.getFirst().memberId()) + " about the promise.",
                    Link.loan(all.getFirst().loanId()));
        }
        if (a.officer() == null) {
            Kept kept = records.kept(w.from(), w.to(), a.branch());
            Builder past = new Builder(since(w.from(), place(a), counted(a)));
            past.say(
                    "promises_kept",
                    kept.kept() + kept.broken() == 0
                            ? "No promise to pay" + at + " was marked kept or broken " + w.words() + "."
                            : "Of the " + n(kept.kept() + kept.broken(), "promise", "promises") + at + " settled "
                                    + w.words() + ", " + kept.kept() + (kept.kept() == 1 ? " was" : " were")
                                    + " kept and " + kept.broken() + (kept.broken() == 1 ? " was" : " were")
                                    + " broken.");
            past.done().lines().forEach(l -> out.take(l.about(), l));
        }
        return out.done();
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

    private static final String CARE =
            "Officers have different borrowers, so ask before you judge: late loans do not prove poor work.";

    AskFound officers(Args a) {
        Builder out = new Builder(now(a));
        if (reach.ownLoans()) {
            return out.plain(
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
                    "Officers" + at + " cannot be compared fairly yet: "
                            + (fair.isEmpty() ? "none has" : "only one has") + " " + FAIR_LOANS
                            + " or more running loans.");
        } else {
            String of = " This compares the " + fair.size() + " loan officers with " + FAIR_LOANS
                    + " or more running loans" + at + ".";
            edge(out, "officers_best", of, fair, true, 'O');
            edge(out, "officers_worst", of, fair, false, 'O');
            collectedMost(out, of, fair, money);
        }
        if (all.size() == 1) {
            out.say("officers_all", side('O', all.getFirst(), money.get(all.getFirst().id), at) + ".");
        } else if (!all.isEmpty()) {
            out.list(
                    "officers_all",
                    "Each loan officer" + at + ", the smallest share late on top:",
                    all.stream()
                            .map(s -> new Row(side('O', s, money.get(s.id), ""), null))
                            .toList());
        }
        if (fair.size() < all.size() && fair.size() >= 2) {
            long few = all.size() - fair.size();
            out.say(
                    "officers_few",
                    n(few, "officer", "officers") + at + (few == 1 ? " has" : " have") + " fewer than " + FAIR_LOANS
                            + " running loans, too few to compare fairly.");
        }
        out.plain("officers_care", CARE);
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
            return out.say("officer", who + " has no running loan" + at + " now.")
                    .done();
        }
        out.say("officer", side('O', s, null, at) + ".");
        List<Side> fair = all.stream().filter(x -> x.loans >= FAIR_LOANS).toList();
        if (s.loans >= FAIR_LOANS && fair.size() >= 2) {
            long better = fair.stream().filter(x -> x.part() < s.part()).count();
            long level = fair.stream().filter(x -> x.part() == s.part()).count();
            out.say(
                    "officer_place",
                    better == 0
                            ? (level > 1
                                            ? who + " is level with the smallest share late"
                                            : who + " has the smallest share late")
                                    + " of the " + fair.size() + " officers with "
                                    + FAIR_LOANS + " or more running loans" + at + "."
                            : better + " of the other " + (fair.size() - 1) + " officers with " + FAIR_LOANS
                                    + " or more running loans" + at + (better == 1 ? " has" : " have")
                                    + " a smaller share late than " + who + ".");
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
        out.plain("officers_care", CARE);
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

    private String side(char kind, Side s, long[] m, String at) {
        return token(kind, s.id) + at + ": " + n(s.loans, "running loan", "running loans") + ", " + money(s.owed)
                + " owed, "
                + (s.late == 0
                        ? "none of it late"
                        : money(s.late) + " of it late (" + share(s.late, s.owed) + ") on " + loans(s.lateLoans))
                + (m == null ? "" : ". Paid in this month: " + money(m[0]));
    }

    private void edge(Builder out, String about, String of, List<Side> ranked, boolean best, char kind) {
        Side s = best ? ranked.getFirst() : ranked.getLast();
        long level = ranked.stream().filter(x -> x.part() == s.part()).count();
        if (level == ranked.size()) {
            if (best) {
                out.say(about, "All have the same share of their money late, " + share(s.late, s.owed) + "." + of);
            }
            return;
        }
        String end = best ? "smallest" : "largest";
        if (level > 1) {
            List<String> names = ranked.stream()
                    .filter(x -> x.part() == s.part())
                    .map(x -> token(kind, x.id))
                    .toList();
            String said = list(names) + " are level with the " + end + " share late, " + share(s.late, s.owed) + ".";
            out.say(about, said + of, said, about.replaceAll("_.*", "_"), null);
            return;
        }
        String said = token(kind, s.id) + " has the " + end + " share late: "
                + (s.late == 0
                        ? "none of the " + money(s.owed) + " owed."
                        : share(s.late, s.owed) + ", or " + money(s.late) + " of the " + money(s.owed) + " owed.");
        out.say(about, said + of, said, about.replaceAll("_.*", "_"), null);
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
        String said = "Borrowers of " + token('O', s.id) + " paid the most this month so far, "
                + money(money.get(s.id)[0]) + ".";
        out.say("officers_paid", said + of, said, "officers_", null);
    }

    AskFound branches(Args a) {
        Builder out = new Builder(now(a));
        if (reach.ownLoans()) {
            return out.plain(
                            "branches",
                            "You can see only the loans you are the officer for, so branches cannot be compared.")
                    .done();
        }
        if (reach.branches().size() < 2) {
            return out.plain(
                            "branches",
                            reach.places() < 2 && reach.everything()
                                    ? "You have only one branch, so there is nothing to compare."
                                    : "You can see only one open branch, so there is nothing to compare.")
                    .done();
        }
        List<Side> all = sides(records.running(null), Running::branchId).stream()
                .filter(s -> reach.branches().containsKey(s.id))
                .toList();
        long[] none = {0, 0};
        Map<UUID, long[]> money = new LinkedHashMap<>();
        records.paid(today.withDayOfMonth(1), today, null)
                .forEach(p -> money.computeIfAbsent(p.branchId(), k -> new long[2])[0] += p.minor());
        boolean whole = comparable(today.withDayOfMonth(1));
        List<Side> fair = all.stream().filter(s -> s.loans >= FAIR_LOANS).toList();
        if (fair.size() >= 2) {
            String of =
                    " This compares the " + fair.size() + " branches with " + FAIR_LOANS + " or more running loans.";
            edge(out, "branches_best", of, fair, true, 'B');
            edge(out, "branches_worst", of, fair, false, 'B');
        }
        List<Side> size = all.stream()
                .sorted(Comparator.comparingLong((Side s) -> s.owed).reversed())
                .toList();
        if (size.size() >= 2 && size.get(0).owed > size.get(1).owed) {
            out.say(
                    "branches_size",
                    token('B', size.getFirst().id) + " is owed the most of your branches: "
                            + money(size.getFirst().owed) + " on " + loans(size.getFirst().loans) + ".");
        }
        out.list(
                "branches_all",
                "Each branch with running loans, the smallest share late on top:",
                all.stream()
                        .map(s -> new Row(side('B', s, whole ? money.getOrDefault(s.id, none) : null, ""), null))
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
        Builder out = new Builder(now(a));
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
            out.say("ending", "No running loan" + at + " ends from today to " + day(until) + ".");
        } else {
            out.say(
                    "ending",
                    n(soon.size(), "running loan" + at + " ends", "running loans" + at + " end") + " from today to "
                            + day(until) + ", with " + money(sum(soon, Running::owedMinor)) + " still to pay.");
            int k = Math.min(a.rows(), soon.size());
            out.list(
                    "ending_who",
                    (k < soon.size()
                                    ? "The first " + k + " to end, out of " + soon.size() + " that end"
                                    : "The running loans that end, the earliest on top,")
                            + at + " from today to " + day(until) + ":",
                    soon.stream()
                            .limit(k)
                            .map(l -> new Row(
                                    member(l.memberId()) + ": ends on " + day(l.lastDue()) + ", " + money(l.owedMinor())
                                            + " still to pay" + (l.lateMinor() > 0 ? ", late now" : ""),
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
                            + " past the last day and still " + (over.size() == 1 ? "owes " : "owe ")
                            + money(sum(over, Running::owedMinor)) + ".",
                    Link.late(a.branch(), a.officer()));
        }
        return out.done();
    }

    AskFound applications(Args a) {
        Builder out = new Builder(now(a));
        String at = at(a);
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
        out.figure(money(sum(all, Asked::minor)) + " asked for");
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
        LocalDate until = today.plusDays(Math.clamp(a.days() == null ? 7 : a.days(), 1, 90));
        Builder out = new Builder(now(a));
        long in = sum(records.due(today, until, null), Due::minor);
        List<Asked> approved = records.applications(null).stream()
                .filter(x -> x.step().equals("approved"))
                .toList();
        long loans = sum(approved, Asked::minor);
        Long owed = records.owedToInvestors(until);
        long investors = owed == null ? 0 : owed;
        String by = "by " + day(until);
        List<String> parts = new ArrayList<>();
        if (loans > 0) {
            parts.add(money(loans) + " for " + loans(approved.size()) + " approved and not paid out");
        }
        if (investors > 0) {
            parts.add(money(investors) + " for investments that have ended or end " + by);
        }
        String unseen = owed == null ? " Investors are not counted: you do not have access to them." : "";
        long left = in - loans - investors;
        if (a.amount() != null && a.amount() > 0) {
            long after = left - a.amount();
            out.say(
                    "cash_lend",
                    (after >= 0
                                    ? "Yes, if everyone pays on the day: " + money(after) + " would be left " + by
                                            + " after you lend " + money(a.amount()) + " and pay what you promised out."
                                    : "Not from what comes in " + by + ": to lend " + money(a.amount())
                                            + " and pay what you promised out, you need " + money(-after)
                                            + " in hand, even if everyone pays on the day.")
                            + unseen);
        }
        out.say(
                "cash",
                "If everyone pays on the day, " + money(in) + " comes in " + by + "."
                        + (parts.isEmpty()
                                ? owed == null
                                        ? " No approved loan is waiting to be paid out."
                                        : " No approved loan or investor is waiting for money by then."
                                : " You have promised out " + list(parts) + ".")
                        + unseen,
                Link.to("insights"));
        out.figure(money(in) + " expected");
        if (!parts.isEmpty()) {
            out.say(
                    "cash_left",
                    (left >= 0
                                    ? "If everyone pays on the day, " + money(left) + " is left " + by
                                            + " after what you promised out."
                                    : "Even if everyone pays on the day, you are " + money(-left)
                                            + " short of what you promised out " + by + ".")
                            + unseen);
        }
        List<Running> late =
                records.running(null).stream().filter(l -> l.lateMinor() > 0).toList();
        if (!late.isEmpty()) {
            out.say(
                    "cash_late",
                    money(sum(late, Running::lateMinor)) + " on " + loans(late.size())
                            + " is late already, so do not count on everyone paying on the day.",
                    Link.late(a.branch(), a.officer()));
        }
        out.plain("cash_hand", "This does not count the cash and bank money you hold now, which I cannot see.");
        return out.step("Count the cash and bank money you hold before you lend.", null)
                .done();
    }

    AskFound savings(Args a) {
        AskWhen w = past(a, "this_month");
        Others o = records.others(w.from(), w.to());
        Builder out = new Builder(Cover.ALL);
        if (o == null) {
            return out.plain(
                            "savings",
                            "You can see only your own loans, so savings and investments are not shown to you.")
                    .done();
        }
        String stood = w.to().equals(today) ? "" : ", as it stood on " + day(w.to());
        if (!o.seesSavings()) {
            out.plain("savings", "You do not have access to savings. Ask your manager.");
        } else if (o.savings()) {
            String place = place(o.savingsIn(), a);
            Builder held = new Builder(new Cover(place, null, counted(o.savingsIn(), a)));
            held.say("savings", "You hold " + money(o.savingsMinor()) + " of members' savings" + stood + ".");
            held.done().lines().forEach(l -> out.take(l.about(), l));
            Builder moves = new Builder(since(w.from(), place, counted(o.savingsIn(), a)));
            moves.say(
                    "savings_moves",
                    "Members saved " + money(o.savedMinor()) + " and withdrew " + money(o.withdrawnMinor()) + " "
                            + w.words() + ".");
            moves.done().lines().forEach(l -> out.take(l.about(), l));
        } else {
            out.plain("savings", "There are no savings accounts in BMS for this business.");
        }
        if (!o.seesInvestments()) {
            out.plain("invested", "You do not have access to investments. Ask your manager.");
        } else if (o.investments()) {
            Link link = Link.to("investments");
            Builder theirs = new Builder(new Cover(place(o.investmentsIn(), a), null, counted(o.investmentsIn(), a)));
            theirs.say(
                    "invested",
                    "Investors have " + money(o.investedMinor()) + " with you" + stood + ", returns not counted.",
                    link);
            String soon = " from today to " + day(today.plusDays(30));
            theirs.say(
                    "invested_soon",
                    o.next30() == 0
                            ? "No investment ends" + soon + "."
                            : n(o.next30(), "investment ends", "investments end") + soon + ", with "
                                    + money(o.next30Minor()) + " to pay back or renew.",
                    link);
            if (o.ended() > 0) {
                theirs.say(
                        "invested_ended",
                        n(o.ended(), "investment has", "investments have") + " ended and "
                                + (o.ended() == 1 ? "is" : "are") + " not paid back or renewed: "
                                + money(o.endedMinor())
                                + (o.ended() == 1 ? ", since " : ", the first since ") + day(o.endedFirst()) + ".",
                        link);
                out.step("Pay back or renew the investments that have ended.", link);
            }
            theirs.done().lines().forEach(l -> out.take(l.about(), l));
        } else {
            out.plain("invested", "There are no investors' investments in BMS for this business.");
        }
        return out.done();
    }

    // ---- Income -----------------------------------------------------------------------------------------------------

    private AskFound noReports() {
        return new Builder(Cover.ALL)
                .plain("income", "You do not have access to income and expenses. Ask your manager.")
                .done();
    }

    /** Rent and wages are often recorded for no branch, so what one branch made is told as that and not as the business's part. */
    static final String LEFT_OUT = "Costs recorded for no branch are not counted.";

    /** The points of How my lending is doing ({@link ExplainMenu}, ADR-212), each with the reasons that moved it. */
    AskFound income(Args a) {
        if (!holds.test(LendingPerformance.PERMISSION)) {
            return noReports();
        }
        AskWhen w = past(a, "this_month");
        List<UUID> scope = scopeOf(a);
        PeriodFacts f = performance.facts(w.from(), w.to(), scope);
        String place = place(scope, a);
        Builder out = new Builder(since(w.from(), place, counted(scope, a)));
        Link link = Link.to("performance");
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        String there = at.isEmpty() && place == null ? "" : " there";
        Figures now = f.now();
        boolean nothing = now.grossMinor() == 0
                && now.recoveredMinor() == 0
                && now.expensesMinor() == 0
                && now.writtenOffMinor() == 0;
        out.say(
                "net",
                nothing
                        ? "No income and no expense" + at + " is recorded " + w.words() + "."
                        : (now.netMinor() == now.grossMinor() && now.expensesMinor() == 0 && now.recoveredMinor() == 0
                                ? "You made " + money(now.netMinor()) + at + " " + w.words()
                                        + ", from interest, fees and penalties, with no expenses recorded"
                                        + there + "."
                                : (now.netMinor() < 0
                                                ? "You made a loss of " + money(-now.netMinor())
                                                : "You made " + money(now.netMinor())
                                                        + (now.expensesMinor() == 0 ? "" : " after expenses"))
                                        + at + " " + w.words() + ": " + money(now.grossMinor())
                                        + " from interest, fees and penalties"
                                        + (now.recoveredMinor() == 0
                                                ? ""
                                                : ", plus " + money(now.recoveredMinor())
                                                        + " got back on written off loans")
                                        + (now.expensesMinor() == 0
                                                ? ", with no expenses recorded" + there
                                                : ", less " + money(now.expensesMinor()) + " of expenses")
                                        + (now.writtenOffMinor() == 0
                                                ? ""
                                                : " and less " + money(now.writtenOffMinor()) + " of loans written off")
                                        + "."),
                link);
        out.note(scope == null ? null : LEFT_OUT).sums(sums(w, a, now));
        if (!nothing) {
            out.figure(made(now.netMinor()));
        }
        String against = AskWhen.span(f.beforeFrom(), f.beforeTo(), today);
        if (!comparable(w.from())) {
            // The cover of every line says so already.
        } else if (!comparable(f.beforeFrom())) {
            tooEarly(out, "change", new LocalDate[] {f.beforeFrom(), f.beforeTo()});
        } else {
            changes(out, f, w, against, at, scope == null ? null : LEFT_OUT, link);
        }
        List<LendingPerformance.ExpenseKind> kinds =
                f.expenseKinds().stream().filter(k -> k.amountMinor() > 0).toList();
        if (!kinds.isEmpty()) {
            int k = Math.min(a.rows(), kinds.size());
            out.list(
                    "expenses",
                    "Your expenses" + at + " " + w.words()
                            + (k < kinds.size() ? ", the " + k + " largest kinds of " + kinds.size() : "") + ":",
                    "Your expenses " + w.brief()
                            + (k < kinds.size() ? ", the " + k + " largest kinds of " + kinds.size() : "") + ":",
                    kinds.stream()
                            .limit(k)
                            .map(x -> new Row(typed.apply(x.name()) + ": " + money(x.amountMinor()), null))
                            .toList());
        }
        if (now.expensesMinor() == 0) {
            out.say(
                    "expenses",
                    "No expense" + at + " is recorded " + w.words()
                            + ", so if you spent any, you made less than this shows.",
                    link);
        }
        if (now.expensesMinor() > f.before().expensesMinor()) {
            out.step("Go through the expenses and see which ones you can bring down.", link);
        } else if (f.arrearsNowMinor() > 0) {
            out.step("Call the borrowers who are late, the largest amounts first.", Link.late(a.branch(), a.officer()));
        }
        return out.done();
    }

    private String made(long net) {
        return net < 0 ? money(-net) + " lost" : money(net) + " made";
    }

    private void changes(Builder out, PeriodFacts f, AskWhen w, String against, String at, String leftOut, Link link) {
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
            if (p.code().equals(ExplainMenu.OPENS)) {
                sideBySide(out, f, w, against, at, p, link);
                out.note(leftOut).figure(made(f.now().netMinor()));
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
            if (p.code().equals("expenses")) {
                out.note(leftOut);
            }
        }
    }

    /** Two periods as a person compares them: earned, spent and left over, both amounts in each row, and what moved it most. */
    private void sideBySide(
            Builder out, PeriodFacts f, AskWhen w, String against, String at, ExplainMenu.Point p, Link link) {
        Figures now = f.now();
        Figures was = f.before();
        List<Row> rows = new ArrayList<>();
        List<AskFound.Cells> cells = new ArrayList<>();
        Map<String, ToLongFunction<Figures>> of = new LinkedHashMap<>();
        of.put("Earned", Figures::grossMinor);
        of.put("Spent", Figures::expensesMinor);
        if (now.writtenOffMinor() != 0 || was.writtenOffMinor() != 0) {
            of.put(LOST, Figures::writtenOffMinor);
        }
        if (now.recoveredMinor() != 0 || was.recoveredMinor() != 0) {
            of.put(BACK, Figures::recoveredMinor);
        }
        of.put("Left over", Figures::netMinor);
        of.forEach((label, amount) -> {
            rows.add(new Row(
                    label + ": " + pair(amount.applyAsLong(now), amount.applyAsLong(was)),
                    label.equals("Left over") ? link : null));
            cells.add(cells(label, List.of(amount.applyAsLong(now), amount.applyAsLong(was)), reach.currency()));
        });
        if (!p.reasons().isEmpty()) {
            rows.add(new Row("Main reason: " + p.reasons().getFirst().words(), null));
        }
        String span = AskWhen.span(w.from(), w.to(), today);
        out.list("change_net_income", span + ", against " + against + at + ":", rows)
                .table(new AskFound.Table(MADE + at + ":", List.of(head(span), head(against)), cells));
    }

    private static final String LOST = "Loans written off";
    private static final String BACK = "Got back on written off loans";
    private static final String MADE = "This is what you made";

    /** What a column is of, in as few words as a phone has room for: "2025 to 23 Dec". A branch keeps its name. */
    static String head(String words) {
        String s = words.replace(" up to ", " to ")
                .replaceAll(
                        "\\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)\\b",
                        "$1");
        return s.startsWith("{") ? s : Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }

    /** A row of the table: short labels, amounts without the currency, which stands once at the top. */
    private static AskFound.Cells cells(String label, List<Long> amounts, String currency) {
        return new AskFound.Cells(
                label.equals(LOST) ? "Written off" : label.equals(BACK) ? "Got back" : label,
                amounts.stream()
                        .map(v -> (v < 0 ? "-" : "")
                                + Money.display(Math.abs(v), currency).replaceFirst("^[A-Z]{3} ", ""))
                        .toList());
    }

    private String pair(long now, long was) {
        return result(now) + ", against " + result(was);
    }

    private AskFound.Sums sums(AskWhen w, Args a, Figures f) {
        return new AskFound.Sums(
                w.from(),
                w.to(),
                w.label(today),
                a.branch(),
                f.grossMinor(),
                f.expensesMinor(),
                f.writtenOffMinor(),
                f.recoveredMinor());
    }

    /**
     * A month or year that is not over is set against the same days of an earlier one, 1 to 23 December against 1 to 23 November:
     * against all of November it would look like a fall (FR-AIA-19). Lines that need no change stay as they are.
     */
    List<Line> sameDays(List<Line> each) {
        LocalDate begun = each.stream()
                .map(Line::sums)
                .filter(x -> x.to().equals(today))
                .map(AskFound.Sums::from)
                .min(Comparator.naturalOrder())
                .orElse(null);
        return each.stream()
                .map(l -> {
                    LocalDate end = begun == null ? null : sameDay(l.sums(), begun);
                    return end == null
                            ? l
                            : income(new Args(
                                            null,
                                            l.sums().from(),
                                            end,
                                            l.sums().branch(),
                                            null,
                                            null,
                                            null,
                                            null,
                                            null,
                                            null,
                                            null,
                                            null))
                                    .lines()
                                    .getFirst();
                })
                .toList();
    }

    /** The day an earlier whole month or year is read up to beside one that began on {@code begun} and still runs; null for no change. */
    private LocalDate sameDay(AskFound.Sums x, LocalDate begun) {
        if (!x.to().isBefore(today)) {
            return null;
        }
        if (wholeYear(x) && begun.getDayOfYear() == 1 && begun.getYear() == today.getYear()) {
            return today.withYear(x.from().getYear());
        }
        if (wholeMonth(x) && begun.equals(today.withDayOfMonth(1))) {
            LocalDate end = x.from().plusDays(ChronoUnit.DAYS.between(begun, today));
            return end.isBefore(x.to()) && today.getDayOfMonth() < today.lengthOfMonth() ? end : null;
        }
        return null;
    }

    private static boolean wholeYear(AskFound.Sums x) {
        return x.from().getDayOfYear() == 1
                && x.to().equals(x.from().withDayOfYear(x.from().lengthOfYear()));
    }

    private static boolean wholeMonth(AskFound.Sums x) {
        return x.from().getDayOfMonth() == 1
                && x.to().equals(x.from().withDayOfMonth(x.from().lengthOfMonth()));
    }

    /** Whether two spans may stand beside each other with nothing said: equally long, two whole months or years, or the same days of two years. */
    private static boolean alike(AskFound.Sums x, AskFound.Sums y) {
        return length(x) == length(y)
                || wholeMonth(x) && wholeMonth(y)
                || x.from().getDayOfYear() == 1
                        && y.from().getDayOfYear() == 1
                        && x.to().getMonth() == y.to().getMonth()
                        && x.to().getDayOfMonth() == y.to().getDayOfMonth();
    }

    private static long length(AskFound.Sums x) {
        return ChronoUnit.DAYS.between(x.from(), x.to()) + 1;
    }

    /**
     * What two or three periods, or branches, made, told of each apart ("compare 2025 with 2026"): the same figures in rows, one
     * amount beside the other. Null when they are not alike enough for that.
     */
    static Line together(List<Line> each, String currency, LocalDate today) {
        boolean when = each.stream().map(l -> l.sums().when()).distinct().count() == each.size();
        boolean where = each.stream().map(l -> l.sums().where()).distinct().count() == each.size();
        if (each.size() > 3
                || !(when || where)
                || each.stream().map(l -> l.cover().place()).distinct().count() > 1) {
            return null;
        }
        List<Line> of = each.stream()
                .sorted(Comparator.comparing((Line l) -> l.sums().from()))
                .toList();
        boolean samePlace = of.stream().map(l -> l.sums().where()).distinct().count() == 1;
        boolean sameDays = of.stream().map(l -> l.sums().when()).distinct().count() == 1;
        Function<AskFound.Sums, String> name = x -> when
                ? x.when() + (samePlace ? "" : x.where().isEmpty() ? " in all your branches" : " at " + x.where())
                : (x.where().isEmpty() ? "all your branches" : x.where()) + (sameDays ? "" : ", " + x.when());
        String common = when
                ? samePlace && !of.getFirst().sums().where().isEmpty()
                        ? " at " + of.getFirst().sums().where()
                        : ""
                : sameDays ? ", " + of.getFirst().sums().when() : "";
        List<Row> rows = new ArrayList<>();
        List<AskFound.Cells> cells = new ArrayList<>();
        java.util.function.BiConsumer<String, ToLongFunction<AskFound.Sums>> words =
                (label, amount) -> rows.add(new Row(
                        label + ": "
                                + of.stream()
                                        .map(l -> {
                                            long v = amount.applyAsLong(l.sums());
                                            return (v < 0 ? "a loss of " : "") + Money.display(Math.abs(v), currency)
                                                    + " (" + name.apply(l.sums()) + ")";
                                        })
                                        .collect(Collectors.joining(", ")),
                        null));
        java.util.function.BiConsumer<String, ToLongFunction<AskFound.Sums>> row = (label, amount) -> {
            words.accept(label, amount);
            cells.add(cells(
                    label, of.stream().map(l -> amount.applyAsLong(l.sums())).toList(), currency));
        };
        row.accept("Earned", AskFound.Sums::earnedMinor);
        row.accept("Spent", AskFound.Sums::spentMinor);
        if (of.stream().anyMatch(l -> l.sums().lostMinor() != 0)) {
            row.accept(LOST, AskFound.Sums::lostMinor);
        }
        if (of.stream().anyMatch(l -> l.sums().recoveredMinor() != 0)) {
            row.accept(BACK, AskFound.Sums::recoveredMinor);
        }
        row.accept("Left over", AskFound.Sums::leftMinor);
        rows.set(rows.size() - 1, new Row(rows.getLast().text(), Link.to("performance")));
        List<AskFound.Sums> spans = of.stream().map(Line::sums).toList();
        if (spans.stream().anyMatch(x -> !alike(x, spans.getFirst()))) {
            rows.add(new Row(unequal(spans, today), null));
        }
        String since = of.stream()
                .map(l -> l.cover().since())
                .filter(Objects::nonNull)
                .findFirst()
                .orElse(null);
        // What was counted is told from all sides: the branch of one of them is never put over the others.
        List<UUID> places = new ArrayList<>();
        of.stream()
                .map(l -> l.cover().branch())
                .filter(x -> !places.contains(x))
                .forEach(places::add);
        Cover cover = places.size() == 1
                ? new Cover(of.getFirst().cover().place(), since, places.getFirst())
                : new Cover(of.getFirst().cover().place(), since, null, java.util.Collections.unmodifiableList(places));
        String names = list(of.stream().map(l -> name.apply(l.sums())).toList());
        String heading = Character.toUpperCase(names.charAt(0)) + names.substring(1) + common + ":";
        return new Line(
                "net",
                cover.whole(heading, true),
                heading,
                cover,
                null,
                null,
                rows,
                null,
                null,
                of.stream().map(Line::note).filter(Objects::nonNull).findFirst().orElse(null),
                null,
                new AskFound.Table(
                        MADE + common + ":",
                        of.stream()
                                .map(l -> name.apply(l.sums()))
                                .map(AskLookups::head)
                                .toList(),
                        cells));
    }

    /** "December 2026 is not over yet: 23 days so far. November 2026 had 30 days." */
    private static String unequal(List<AskFound.Sums> spans, LocalDate today) {
        Map<String, String> said = new LinkedHashMap<>();
        for (AskFound.Sums x : spans) {
            boolean runs = x.to().equals(today) && !wholeMonth(x) && !wholeYear(x);
            boolean year = x.from().getDayOfYear() == 1 && x.to().getMonthValue() > 1;
            String name =
                    !runs || x.from().getDayOfMonth() != 1 || !year && x.from().getMonth() != today.getMonth()
                            ? x.when()
                            : year ? String.valueOf(x.from().getYear()) : AskWhen.month(x.from());
            said.putIfAbsent(
                    name,
                    runs && !name.equals(x.when())
                            ? name + " is not over yet: " + days(length(x)) + " so far."
                            : Character.toUpperCase(name.charAt(0)) + name.substring(1) + " had " + days(length(x))
                                    + ".");
        }
        return "Not equally long. " + String.join(" ", said.values());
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
        List<UUID> scope = scopeOf(a);
        String place = place(scope, a);
        String leftOut =
                scope != null && (measure.equals("net_income") || measure.equals("expenses")) ? LEFT_OUT : null;
        Builder out = new Builder(new Cover(place, null, counted(scope, a)));
        Link link = Link.to("performance");
        String at = a.branch() == null ? "" : " at " + token('B', a.branch());
        int count = Math.clamp(a.months() == null ? 6 : a.months(), 2, 12);
        List<MonthFigures> found = performance.months(count + 1, scope);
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
                out.note(leftOut);
            } else {
                thirds(out, name + at, full, of, leftOut, link);
                extreme(out, "months_most", span, name + at, "highest", full, of, most, leftOut, link);
                extreme(out, "months_least", span, name + at, "lowest", full, of, least, leftOut, link);
            }
        } else {
            out.say(
                    "months_most",
                    "There are not enough full months to compare yet: "
                            + (reach.completeSince() == null
                                    ? "no loan is in BMS."
                                    : "your full records start only on " + day(reach.completeSince()) + "."));
        }
        Builder each = new Builder(since(held.getFirst().from(), place, counted(scope, a)));
        each.list(
                "months_all",
                Character.toUpperCase(name.charAt(0)) + name.substring(1) + at + ", month by month:",
                held.stream()
                        .map(m -> new Row(
                                AskWhen.month(m.from())
                                        + (m.from().equals(today.withDayOfMonth(1)) ? " so far" : "") + ": "
                                        + result(of.applyAsLong(m.figures())),
                                null))
                        .toList());
        each.note(leftOut);
        each.done().lines().forEach(l -> out.take(l.about(), l));
        return out.done();
    }

    private String result(long minor) {
        return minor < 0 ? "a loss of " + money(-minor) : money(minor);
    }

    /** The last three full months against the three before them: whether it grows, without one odd month deciding. */
    private void thirds(
            Builder out, String name, List<MonthFigures> full, ToLongFunction<Figures> of, String leftOut, Link link) {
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
        out.note(leftOut);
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
            String leftOut,
            Link link) {
        List<String> which = full.stream()
                .filter(m -> of.applyAsLong(m.figures()) == value)
                .map(m -> AskWhen.month(m.from()))
                .toList();
        out.say(about, span + name + " was " + word + " in " + list(which) + ", " + result(value) + ".", link);
        out.note(leftOut);
    }

    // ---- The whole business -----------------------------------------------------------------------------------------

    AskFound overview(Args a) {
        Builder out = new Builder(now(a));
        List<Running> all = records.running(a.branch());
        String at = at(a);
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
            out.figure(money(sum(all, Running::owedMinor)) + " owed to you");
        }
        AskFound late = late(here);
        take(out, late, "late", "late_change", "late_most", "late_call");
        month(here, at).done().lines().forEach(l -> out.take(l.about(), l));
        due(new Args("today", null, null, a.branch(), null, null, null, 3, null, null, null, null), true)
                .lines()
                .stream()
                .filter(l -> l.about().equals("due"))
                .forEach(l -> out.take("due_today", l));
        take(out, due(here, true), "due");
        take(out, applications(here), "waiting");
        Others o = reach.ownLoans() || a.branch() != null ? null : records.others(today, today);
        if (o != null && o.ended() > 0) {
            take(
                    out,
                    savings(new Args("today", null, null, null, null, null, null, null, null, null, null, null)),
                    "invested_ended");
        }
        late.steps().forEach(s -> out.step(s.text(), s.link()));
        return out.done();
    }

    /** This month in one short sentence each: paid to the business, made and lent out, against the same days of the month before. */
    private Builder month(Args here, String at) {
        AskWhen w = past(here, "this_month");
        LocalDate[] b = before(w.from(), w.to());
        boolean compare = !w.from().equals(today) && comparable(b[0]);
        String so = " " + w.brief();
        String then = " from " + AskWhen.span(b[0], b[1], today) + ".";
        Link link = Link.to("performance");
        Builder out = new Builder(since(w.from(), place(here), counted(here)));
        long paid = sum(paid(w.from(), w.to(), here), Paid::minor);
        long paidThen = compare ? sum(paid(b[0], b[1], here), Paid::minor) : 0;
        out.say(
                "paid",
                (paid == 0
                                ? "No payment from borrowers" + at + " is recorded" + so
                                : "Borrowers" + at + " paid you " + money(paid) + so)
                        + (compare ? against(paid, paidThen, then) : "."),
                link);
        if (paid > 0) {
            out.figure(money(paid) + " paid to you");
        }
        if (holds.test(LendingPerformance.PERMISSION)) {
            List<UUID> scope = scopeOf(here);
            PeriodFacts f = performance.facts(w.from(), w.to(), scope);
            long made = f.now().netMinor();
            Builder net = new Builder(since(w.from(), place(scope, here), counted(scope, here)));
            net.say(
                    compare ? "change_net_income" : "net",
                    "You made " + result(made) + (f.now().expensesMinor() == 0 ? "" : " after expenses") + at + so
                            + (f.now().expensesMinor() == 0 ? ", with no expenses recorded" : "")
                            + (compare ? ", against " + result(f.before().netMinor()) + then : "."),
                    link);
            net.note(scope == null ? null : LEFT_OUT).figure(made(made));
            net.done().lines().forEach(l -> out.take(l.about(), l));
        }
        long lent = sum(lent(w.from(), w.to(), here), Lent::minor);
        long lentThen = compare ? sum(lent(b[0], b[1], here), Lent::minor) : 0;
        out.say(
                "lent",
                (lent == 0 ? "No loan" + at + " was given out" + so : "You lent out " + money(lent) + at + so)
                        + (compare ? against(lent, lentThen, then) : "."),
                link);
        if (lent > 0) {
            out.figure(money(lent) + " lent out");
        }
        return out;
    }

    /** ", X more than from 1 to 23 November." */
    private String against(long now, long was, String then) {
        return now == was
                ? ", the same as" + then
                : now == 0
                        ? ", after " + money(was) + then
                        : was == 0
                                ? ", after nothing" + then
                                : ", " + money(Math.abs(now - was)) + (now > was ? " more" : " less") + " than" + then;
    }

    /** The first line about each of the things wanted, as it stands. */
    private static void take(Builder out, AskFound from, String... wanted) {
        Set<String> left = new HashSet<>(Set.of(wanted));
        from.lines().stream().filter(l -> left.remove(l.about())).forEach(l -> out.take(l.about(), l));
    }

    AskFound watched() {
        Builder out = new Builder(now(Args.NONE));
        if (!holds.test(LoanWatchFindings.PERMISSION)) {
            return out.plain("watch", "You do not have access to Loans to watch. Ask your manager.")
                    .done();
        }
        List<LoanWatchFindings.Told> told = watch.forCaller(6);
        if (told.isEmpty()) {
            return out.say("watch", "Loans to watch shows nothing unusual today.")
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
