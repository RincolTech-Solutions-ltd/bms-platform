package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.kernel.Money;
import com.rincoltech.bms.lending.insights.MorningFigures.Coming;
import com.rincoltech.bms.lending.insights.MorningFigures.Coverage;
import com.rincoltech.bms.lending.insights.MorningFigures.DueToday;
import com.rincoltech.bms.lending.insights.MorningFigures.Late;
import com.rincoltech.bms.lending.insights.MorningFigures.Loan;
import com.rincoltech.bms.lending.insights.MorningFigures.Morning;
import com.rincoltech.bms.lending.insights.MorningFigures.SameDays;
import com.rincoltech.bms.lending.insights.MorningFigures.Waiting;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;

/**
 * The owner's morning brief (issue #1377, ADR-215): at most {@link #MOST} points, the most important first, or one line on a day
 * that needs nothing. Our code writes every sentence and ranks the points; no AI is asked.
 *
 * <ul>
 *   <li>A point is offered only when each of its sentences is true of the figures: what is happening, why it matters today, and
 *       one thing to do with the screen where it is done.
 *   <li>The rank is the money at stake times how soon something must be done ({@link Point#weight}), so a payment due today
 *       comes before a larger one due next week. A point of almost no money is left out when there is another to tell.
 *   <li>A month is set against last month over the same full days, the first to yesterday, never against a whole month.
 *   <li>Loan officers are in none of the points. A member's name is written only when {@link MorningFigures} gave it.
 * </ul>
 */
final class MorningBrief {

    static final int MOST = 3;

    /** A point of less than one part in this many of everything owed is not told beside another. */
    private static final long TOO_SMALL = 500;

    /** Where the thing to do is done: the rows behind the point on the Insights page, a loan, or the investments that end soon. */
    record Link(
            String screen,
            UUID loanId,
            String table,
            Map<String, String> params,
            String title,
            LocalDate from,
            LocalDate to) {

        static Link loan(UUID id) {
            return new Link("loan", id, null, null, null, null, null);
        }

        static Link investments() {
            return new Link("investments", null, null, null, null, null, null);
        }
    }

    /**
     * @param code what the point is about, for tests and the screen's key
     * @param weight the rank: money at stake times how soon
     */
    record Point(String code, String happening, String why, String action, Link link, long weight) {}

    /** What the person may open or decide, so an action never leads to a closed door. */
    record May(boolean openLoans, boolean decide, boolean openInvestments) {}

    /**
     * @param quiet the one line of a day with no point, else null
     */
    record Brief(List<Point> points, String quiet) {}

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.ENGLISH);
    private static final DateTimeFormatter SHORT_DAY = DateTimeFormatter.ofPattern("d MMMM", Locale.ENGLISH);
    private static final DateTimeFormatter LONG_DAY = DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.ENGLISH);
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("MMMM", Locale.ENGLISH);

    private final Morning m;
    private final May may;
    private final List<Point> points = new ArrayList<>();

    private MorningBrief(Morning m, May may) {
        this.m = m;
        this.may = may;
    }

    static Brief of(Morning m, May may) {
        List<Point> all = candidates(m, may);
        List<Point> told = all.stream()
                .filter(p -> all.size() == 1 || p.weight() * TOO_SMALL >= m.owedMinor())
                .toList();
        List<Point> kept = told.isEmpty() ? all : told;
        List<Point> first = kept.subList(0, Math.min(MOST, kept.size()));
        return new Brief(List.copyOf(first), first.isEmpty() ? quiet(m) : null);
    }

    /** Every point true of the figures, the most important first. */
    static List<Point> candidates(Morning m, May may) {
        MorningBrief b = new MorningBrief(m, may);
        b.dueToday();
        b.late();
        b.moneyOut();
        b.decide();
        b.ending();
        b.coming();
        // On a tie the order above stands: the sort is stable.
        return b.points.stream()
                .sorted(Comparator.comparingLong(Point::weight).reversed())
                .toList();
    }

    // ---- The points -------------------------------------------------------------------------------------------------

    private void dueToday() {
        DueToday d = m.dueToday();
        if (d.loans() == 0 || d.minor() <= 0 || oneLoanLateAndDue()) {
            return;
        }
        String happening;
        String why;
        if (d.loans() == 1) {
            happening = money(d.minor()) + " is due today from " + who(d.largest()) + " and is not paid yet.";
            why = d.alreadyLate() == 1
                    ? "This loan is already late with an earlier payment."
                    : "If it is not paid today, the loan is late tomorrow.";
        } else {
            happening = money(d.minor()) + " is due today on " + d.loans() + " loans and is not paid yet.";
            why = d.alreadyLate() == 0
                    ? "Any loan not paid today is late tomorrow."
                    : (d.alreadyLate() == d.loans()
                                    ? "All of them are"
                                    : d.alreadyLate() == 1 ? "1 of them is" : d.alreadyLate() + " of them are")
                            + " already late with an earlier payment.";
        }
        add(
                "due_today",
                happening,
                why,
                d.loans() == 1 ? "Remind them today" : "See who to remind today",
                d.loans() == 1 && may.openLoans()
                        ? Link.loan(d.largest().id())
                        : rows("expected", Map.of("date", m.today().toString()), "Due today"),
                d.minor() * 4);
    }

    /** The one loan due today is the one loan late: said once, as late. */
    private boolean oneLoanLateAndDue() {
        return m.dueToday().loans() == 1
                && m.late().loans() == 1
                && m.dueToday().largest().id().equals(m.late().largest().id());
    }

    private void late() {
        Late l = m.late();
        if (l.loans() == 0 || l.minor() <= 0) {
            return;
        }
        // Money late for months is as large tomorrow, so it counts half of what is newly late.
        long weight = (l.minor() - l.veryLateMinor()) * 2 + l.veryLateMinor();
        if (l.loans() == 1) {
            Loan one = l.largest();
            boolean dueToo = oneLoanLateAndDue();
            add(
                    "late",
                    start(one) + " is " + days(one.days()) + " late with " + money(l.minor()) + ".",
                    dueToo
                            ? "Another " + money(m.dueToday().minor()) + " is due today and is not paid yet."
                            : one.days() == 1
                                    ? "The payment was due yesterday."
                                    : one.days() >= 24 && one.days() <= 30
                                            ? "It passes 30 days late within a week if nothing is paid."
                                            : "The oldest unpaid payment was due on "
                                                    + day(m.today().minusDays(one.days())) + ".",
                    one.days() > 90
                            ? "Agree a new plan, or decide to write it off"
                            : "Call them and agree a day to pay",
                    may.openLoans() ? Link.loan(one.id()) : lateRows(1, null, "Late loans"),
                    dueToo ? weight + m.dueToday().minor() * 4 : weight);
            return;
        }
        String happening = l.loans() == m.running()
                ? money(l.minor()) + " is late, on " + (l.loans() == 2 ? "both" : "all " + l.loans())
                        + " loans running."
                : money(l.minor()) + " is late on " + l.loans() + " loans.";
        String why;
        String action = "Call the borrowers, largest amount first";
        Link link = lateRows(1, null, "Late loans");
        String fall = fall();
        if (l.largest().minor() * 2 > l.minor()) {
            Loan top = l.largest();
            why = money(top.minor()) + " of it is " + (top.memberName() == null ? "on " : "with ") + who(top) + ", "
                    + days(top.days()) + " late.";
            action = "Start with " + (top.memberName() == null ? "this loan" : top.memberName());
            link = may.openLoans() ? Link.loan(top.id()) : link;
        } else if (fall != null && m.sameDays().minor() * 2 <= m.sameDays().beforeMinor()) {
            why = fall;
        } else if (l.sinceYesterday() > 0) {
            why = (l.sinceYesterday() == l.loans() ? "All" : l.sinceYesterday()) + " of them fell behind yesterday.";
            action = l.sinceYesterday() == 1 ? "Call that borrower today" : "Call those borrowers today";
            link = lateRows(1, 1, "Late since yesterday");
        } else if (l.nearThirty() > 0) {
            why = (l.nearThirty() == l.loans() ? "All" : l.nearThirty())
                    + (l.nearThirty() == 1 ? " of them passes" : " of them pass")
                    + " 30 days late within a week if nothing is paid.";
            action = l.nearThirty() == 1 ? "Call that borrower first" : "Call those borrowers first";
            link = lateRows(24, 30, "Close to 30 days late");
        } else if (l.veryLateMinor() * 2 > l.minor()) {
            why = money(l.veryLateMinor()) + " of it is on "
                    + (l.veryLate() == 1 ? "1 loan that is" : l.veryLate() + " loans that are")
                    + " more than 90 days late.";
            action = "Decide what to do with the oldest loans";
            link = lateRows(91, null, "More than 90 days late");
        } else if (fall != null) {
            why = fall;
        } else if (l.earlierOn() != null && l.earlierMinor() > 0 && sharp(l.minor(), l.earlierMinor())) {
            why = "That is up from " + money(l.earlierMinor()) + " on " + day(l.earlierOn()) + ".";
        } else {
            why = "The longest has been late for " + days(l.longestDays()) + ".";
        }
        add("late", happening, why, action, link, weight);
    }

    /** Approved loans not paid out yet and investments that end, beside what borrowers are due to pay by the same day. */
    private void moneyOut() {
        Waiting a = m.approved();
        long out = a.minor() + m.investorsMinor();
        if (out <= 0) {
            return;
        }
        String until = SHORT_DAY.format(m.coming().until());
        List<String> happening = new ArrayList<>();
        if (a.loans() == 1) {
            happening.add(
                    a.oldest().memberName() == null
                            ? "Loan " + a.oldest().loanNo() + " of " + money(a.minor())
                                    + " is approved but not paid out."
                            : a.oldest().memberName() + "'s loan of " + money(a.minor())
                                    + " is approved but not paid out.");
        } else if (a.loans() > 1) {
            happening.add(a.loans() + " approved loans, " + money(a.minor()) + " in all, are not paid out yet.");
        }
        if (m.investorsMinor() > 0) {
            happening.add("Investments worth " + money(m.investorsMinor()) + (a.loans() > 0 ? " also" : "") + " end by "
                    + until + ", to pay back or renew.");
        }
        long in = m.dueToday().minor() + m.coming().minor();
        boolean short_ = in < out;
        String why = in <= 0
                ? "Nothing falls due from borrowers by " + until + "."
                : (short_ ? "Only " : "") + money(in) + " falls due from borrowers by " + until + ".";
        String action;
        Link link;
        if (a.loans() == 0) {
            action = short_ ? "Plan the cash for them" : "See which ones";
            link = may.openInvestments() ? Link.investments() : null;
        } else {
            action = short_
                    ? "Check your cash before you pay out"
                    : a.loans() == 1 ? "Pay it out or agree a day" : "Pay them out or agree a day";
            link = a.loans() == 1 && may.openLoans()
                    ? Link.loan(a.oldest().id())
                    : rows("loans_by_status", Map.of("status", "approved"), "Approved, not paid out");
        }
        add("money_out", String.join(" ", happening), why, action, link, short_ ? out / 2 : out / 4);
    }

    private void decide() {
        boolean ready = m.appraised().loans() > 0;
        Waiting w = ready ? m.appraised() : m.submitted();
        if (w.loans() == 0) {
            return;
        }
        String step = ready ? "for a decision" : "to be appraised";
        Loan first = w.oldest();
        String happening = w.loans() == 1
                ? (first.memberName() == null
                        ? "Loan application " + first.loanNo() + " for " + money(w.minor()) + " is waiting " + step
                                + "."
                        : first.memberName() + "'s application for " + money(w.minor()) + " is waiting " + step + ".")
                : w.loans() + " loan applications, " + money(w.minor()) + " in all, are waiting " + step + ".";
        long waited = first.on() == null ? 0 : Math.max(0, ChronoUnit.DAYS.between(first.on(), m.today()));
        String when = waited == 0 ? "today" : waited == 1 ? "yesterday" : waited + " days ago, on " + day(first.on());
        String why = (w.loans() == 1 ? "It was" : "The first was") + " sent in " + when + ".";
        String action = !ready
                ? (w.loans() == 1 ? "Have it appraised" : "Have the first one appraised")
                : may.decide() ? (w.loans() == 1 ? "Decide on it" : "Decide on the first one") : "Ask for a decision";
        add(
                "decide",
                happening,
                why,
                action,
                w.loans() == 1 && may.openLoans()
                        ? Link.loan(first.id())
                        : rows(
                                "loans_by_status",
                                Map.of("status", ready ? "appraised" : "submitted"),
                                ready ? "Waiting for a decision" : "Waiting to be appraised"),
                waited >= 3 ? w.minor() / 2 : w.minor() / 4);
    }

    /** A loan that ends soon with a tenth or more of everything owed still on it. */
    private void ending() {
        Loan e = m.ending();
        if (e == null || e.minor() * 10 < m.owedMinor()) {
            return;
        }
        long share = percent(e.minor(), m.owedMinor());
        add(
                "ending",
                (e.memberName() == null ? "Loan " + e.loanNo() : e.memberName() + "'s loan") + " ends on "
                        + DAY.format(e.on()) + " with " + money(e.minor()) + " still to pay.",
                m.running() == 1
                        ? "It is the only loan running."
                        : "That is " + share + "% of everything borrowers owe.",
                "Ask now how they will pay it",
                may.openLoans() ? Link.loan(e.id()) : rows("active_loans", Map.of(), "Running loans"),
                !e.on().isAfter(m.coming().until()) ? e.minor() * 2 : e.minor());
    }

    /** A week in which a quarter or more of everything owed falls due, and not mostly on the loan told as ending. */
    private void coming() {
        Coming c = m.coming();
        Loan e = m.ending();
        boolean toldAsEnding = e != null
                && e.minor() * 10 >= m.owedMinor()
                && !e.on().isAfter(c.until())
                && e.minor() * 2 >= c.minor();
        if (c.loans() < 2 || c.minor() * 4 < m.owedMinor() || c.minor() <= 0 || toldAsEnding) {
            return;
        }
        add(
                "coming",
                money(c.minor()) + " is due in the next 7 days on " + c.loans() + " loans.",
                c.heaviestMinor() == c.minor()
                        ? "All of it is due on " + DAY.format(c.heaviestDay()) + "."
                        : c.heaviestAlone()
                                ? "The biggest day is " + DAY.format(c.heaviestDay()) + ", with "
                                        + money(c.heaviestMinor()) + "."
                                : "The first payments, " + money(c.firstDayMinor()) + ", are due on "
                                        + DAY.format(c.firstDay()) + ".",
                "See who to remind",
                rows("forecast", Map.of("days", "7"), "Due in the next 7 days"),
                c.minor() / 2);
    }

    /**
     * Borrowers paying much less than last month, or null. Said with what is late and never by itself: when nothing of this
     * month is unpaid, less came in because less was due.
     */
    private String fall() {
        SameDays d = m.sameDays();
        if (d == null || d.beforeMinor() <= 0 || !sharp(d.beforeMinor(), d.minor()) || d.unpaidMinor() <= 0) {
            return null;
        }
        String before = money(d.beforeMinor()) + " in the same days of " + MONTH.format(d.beforeFrom()) + ".";
        return d.minor() == 0
                ? "Borrowers paid nothing from " + span(d) + ", after " + before
                : "Borrowers paid " + money(d.minor()) + " from " + span(d) + ", down from " + before;
    }

    // ---- A day with nothing to do
    // --------------------------------------------------------------------------------------

    private static String quiet(Morning m) {
        if (m.running() == 0) {
            return "No loan is running and no application is waiting.";
        }
        String line = "Nothing needs you today: no payment is late or due.";
        SameDays d = m.sameDays();
        if (d != null && d.beforeMinor() > 0 && d.minor() > d.beforeMinor() && sharp(d.minor(), d.beforeMinor())) {
            return line + " Borrowers paid " + Money.display(d.minor(), m.currency()) + " from " + span(d)
                    + ", up from "
                    + Money.display(d.beforeMinor(), m.currency()) + " in the same days of "
                    + MONTH.format(d.beforeFrom())
                    + ".";
        }
        Coming c = m.coming();
        return line
                + (c.firstDay() == null
                        ? " Nothing is due in the next 7 days either."
                        : " Next is " + Money.display(c.firstDayMinor(), m.currency()) + " on "
                                + DAY.format(c.firstDay()) + ".");
    }

    // ---- Words ------------------------------------------------------------------------------------------------------

    private void add(String code, String happening, String why, String action, Link link, long weight) {
        points.add(new Point(code, happening, why, action, link, weight));
    }

    /** {@code large} is at least 30% more than {@code small}: 13 for every 10. */
    private static boolean sharp(long large, long small) {
        return large * 10 >= small * 13;
    }

    private Link rows(String table, Map<String, String> params, String title) {
        return new Link("rows", null, table, new TreeMap<>(params), title, m.today(), m.today());
    }

    private Link lateRows(int least, Integer most, String title) {
        Map<String, String> params = new TreeMap<>();
        params.put("min_dpd", String.valueOf(least));
        if (most != null) {
            params.put("max_dpd", String.valueOf(most));
        }
        return rows("arrears", params, title);
    }

    private String money(long minor) {
        return Money.display(minor, m.currency());
    }

    private static String who(Loan l) {
        return l.memberName() == null ? "loan " + l.loanNo() : l.memberName();
    }

    private static String start(Loan l) {
        return l.memberName() == null ? "Loan " + l.loanNo() : l.memberName();
    }

    private static String days(long n) {
        return n == 1 ? "1 day" : n + " days";
    }

    /** A past day, with its year when that is not plain from the day and month. */
    private String day(LocalDate d) {
        return (d.isAfter(m.today().minusDays(300)) ? SHORT_DAY : LONG_DAY).format(d);
    }

    /** {@code 1 to 21 December}. */
    private static String span(SameDays d) {
        return d.from().getDayOfMonth() + " to " + SHORT_DAY.format(d.to());
    }

    /** Half up. */
    private static long percent(long part, long whole) {
        return whole <= 0 ? 0 : (part * 200 + whole) / (whole * 2);
    }

    /** Said under the brief when it does not cover the whole business. */
    static String covers(Coverage c) {
        return switch (c) {
            case EVERYTHING -> "";
            case SOME_BRANCHES -> " It covers the branches you can see.";
            case OWN_LOANS -> " It covers the loans you are the officer for.";
        };
    }
}
