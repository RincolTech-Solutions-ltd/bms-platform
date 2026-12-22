package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Day;
import com.rincoltech.bms.retail.cashbook.internal.CashFigures.Position;
import com.rincoltech.bms.retail.purchasing.CashPurchases.Restock;
import com.rincoltech.bms.retail.reports.CashGapCauses;
import com.rincoltech.bms.retail.reports.CashGapCauses.Cause;
import com.rincoltech.bms.retail.reports.CashGapCauses.Signal;
import com.rincoltech.bms.retail.sales.CashSales.Sale;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NavigableMap;
import java.util.NavigableSet;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.LongFunction;

/**
 * The fixed rules of the cash book's "why" (issue #1146, ADR-172), as pure functions over figures already read, so every
 * rule is tested without a database. Signals say what looks wrong on a day; causes point at the records that most likely
 * made it so. Nothing here guesses beyond the records: a cause is a record that matches a rule, worded with its own
 * amount and day.
 */
final class CashGapRules {

    /** Days with nothing banked before unbanked cash counts as growing. */
    static final int UNBANKED_DAYS = 3;

    /** How far back the rules look for the record that took the opening below zero. */
    static final int LOOKBACK_DAYS = 31;

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.US);

    private CashGapRules() {}

    /** A cash expense, as the rules need it. */
    record Expense(UUID id, LocalDate day, long amountMinor, String category, String item) {}

    /**
     * A record that takes cash out of the drawer (a cash expense, savings, a banking or a cash restock), entered on a later
     * day than the one it is dated.
     */
    record Late(String kind, UUID id, LocalDate day, long amountMinor, LocalDate enteredOn) {}

    /** The kinds of {@link Late} the rules list: only those that take cash out of the drawer. */
    static final Set<String> CASH_OUT_KINDS = Set.of("expense", "savings", "banking", "restock");

    /** A record entered this many days after its day or fewer is not late: the evening's entries made the next morning. */
    static final int LATE_AFTER_DAYS = 1;

    /**
     * One branch's derived cash book, read once and asked about any of its days: the live days, the ledger positions, the
     * unbanked running total and the days something was banked, all sorted maps so each question is a lookup, never a scan.
     */
    record Book(
            LocalDate firstLive,
            NavigableMap<LocalDate, Day> days,
            NavigableMap<LocalDate, Position> positions,
            NavigableMap<LocalDate, Long> running,
            NavigableSet<LocalDate> bankingDays,
            NavigableSet<LocalDate> anyBankingDays,
            long toleranceMinor) {

        static Book of(
                LocalDate firstLive,
                NavigableMap<LocalDate, Day> days,
                Map<LocalDate, Position> positions,
                Map<LocalDate, Long> running,
                long toleranceMinor) {
            NavigableSet<LocalDate> banked = new TreeSet<>();
            NavigableSet<LocalDate> any = new TreeSet<>();
            for (Day d : days.values()) {
                if (d.bankedNet() > 0) {
                    any.add(d.date());
                }
                if (firstLive != null && !d.date().isBefore(firstLive) && !d.historical() && d.bankedNet() > 0) {
                    banked.add(d.date());
                }
            }
            return new Book(
                    firstLive, days, new TreeMap<>(positions), new TreeMap<>(running), banked, any, toleranceMinor);
        }

        /** The last live day on or before {@code date} with something banked, or null. */
        LocalDate lastBanked(LocalDate date) {
            return bankingDays.floor(date);
        }

        /**
         * As {@link #lastBanked}, with the bankings imported from the history the days hold: what may be told. They change no
         * signal, since the unbanked running total does not count them.
         */
        LocalDate lastTold(LocalDate date) {
            return anyBankingDays.floor(date);
        }

        /** The unbanked running total at the end of the last live day on or before {@code date}, or null. */
        Long runningOn(LocalDate date) {
            Map.Entry<LocalDate, Long> e = running.floorEntry(date);
            return e == null ? null : e.getValue();
        }
    }

    /** Every figure the rules read for one branch and day. */
    record Inputs(
            LocalDate date,
            Book book,
            List<Expense> expenses,
            List<Restock> restocks,
            List<Sale> sales,
            List<Late> late) {}

    static String day(LocalDate d) {
        return d.format(DAY);
    }

    /** The day's cash takings less its cash sale voids, never below zero: the cash the till took in. */
    static long takings(Day d) {
        return d == null ? 0 : Math.max(0, d.cashTakings() - d.cashSaleVoids());
    }

    // ----------------------------------------------------------------------------------- signals

    /**
     * What looks wrong on {@code date}: the opening below zero; the day's banking off what was expected beyond the
     * tolerance, except more banked that the unbanked cash carried in from earlier days covers (a catch-up banking); and
     * unbanked cash above the tolerance that grew over {@link #UNBANKED_DAYS} days or more with nothing banked. Empty when the
     * day looks right or was imported. Each check is a lookup in the book, so the daily report asks it for every day of a
     * long range cheaply.
     */
    static List<Signal> signals(LocalDate date, Book b) {
        List<Signal> out = new ArrayList<>();
        Day today = b.days().get(date);
        if (today != null && today.historical()) {
            return out;
        }
        Position p = b.positions().get(date);
        Long opening = p != null ? Long.valueOf(p.openingMinor()) : openingFromBefore(date, b.positions());
        if (opening != null && opening < 0) {
            out.add(new Signal(CashGapCauses.OPENING_BELOW_ZERO, opening, 0, wentBelowZero(date, b.positions())));
        }
        if (today != null && today.bankedNet() > 0) {
            String flag = CashFlag.of(today.expectedToBank(), today.bankedNet(), b.toleranceMinor());
            long difference = today.bankedNet() - today.expectedToBank();
            if (CashFlag.SHORTFALL.equals(flag)
                    || (CashFlag.SURPLUS.equals(flag) && difference > carriedIn(date, b) + b.toleranceMinor())) {
                out.add(new Signal(CashGapCauses.BANKED_DIFFERS, difference, 0, null));
            }
        }
        Long unbanked = b.runningOn(date);
        if (b.firstLive() != null && unbanked != null && unbanked > b.toleranceMinor()) {
            LocalDate last = b.lastBanked(date);
            long since = last == null
                    ? ChronoUnit.DAYS.between(b.firstLive(), date) + 1
                    : ChronoUnit.DAYS.between(last, date);
            Long before = b.runningOn(date.minusDays(UNBANKED_DAYS));
            if (since >= UNBANKED_DAYS && unbanked > (before == null ? 0 : before)) {
                LocalDate told = b.lastTold(date);
                long days = told == null ? since : Math.min(since, ChronoUnit.DAYS.between(told, date));
                out.add(new Signal(CashGapCauses.UNBANKED_GROWING, unbanked, (int) days, null));
            }
        }
        return out;
    }

    /** The unbanked cash left from the live days before {@code date}, never below zero: what a catch-up banking may bank. */
    static long carriedIn(LocalDate date, Book b) {
        Long before = b.runningOn(date.minusDays(1));
        return before == null ? 0 : Math.max(0, before);
    }

    /** The opening of a day with no movement: the closing of the last day before it that has a position. */
    private static Long openingFromBefore(LocalDate date, NavigableMap<LocalDate, Position> positions) {
        Map.Entry<LocalDate, Position> e = positions.lowerEntry(date);
        if (e == null) {
            return null;
        }
        Position p = e.getValue();
        return p.closingMinor() + p.otherMovementsMinor();
    }

    /**
     * The day the cash went below zero and stayed there up to {@code date}: walking back over at most {@link
     * #LOOKBACK_DAYS} days with a position, the day whose opening was zero or more and whose closing was below zero. Null when
     * the run began before them (or before the positions read).
     */
    static LocalDate wentBelowZero(LocalDate date, NavigableMap<LocalDate, Position> positions) {
        int seen = 0;
        for (Position p : positions.headMap(date, false).descendingMap().values()) {
            if (++seen > LOOKBACK_DAYS) {
                return null;
            }
            long closing = p.closingMinor() + p.otherMovementsMinor();
            if (closing >= 0) {
                return null;
            }
            if (p.openingMinor() >= 0) {
                return p.day().date();
            }
        }
        return null;
    }

    // ------------------------------------------------------------------------------------ causes

    /** The likely causes of each signal, most likely first, at most {@link CashGapCauses#MAX_CAUSES}. */
    static List<Cause> causes(List<Signal> signals, Inputs in, LongFunction<String> money) {
        List<Cause> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (Signal s : signals) {
            List<Ranked> found = switch (s.code()) {
                case CashGapCauses.OPENING_BELOW_ZERO -> openingCauses(s, in, money);
                case CashGapCauses.BANKED_DIFFERS -> bankedCauses(s, in, money);
                case CashGapCauses.UNBANKED_GROWING -> List.of(bankingNotRecorded(s, in, money));
                default -> List.of();
            };
            found.stream()
                    .sorted(Comparator.comparingInt(Ranked::rank)
                            .thenComparing(r -> -r.cause().amountMinor())
                            .thenComparing(
                                    r -> r.cause().businessDate(), Comparator.nullsLast(Comparator.reverseOrder()))
                            .thenComparing(r -> String.valueOf(r.cause().recordId())))
                    .forEach(r -> {
                        if (seen.add(r.cause().code() + ":" + r.cause().recordId() + ":"
                                + r.cause().recordKind())) {
                            out.add(r.cause());
                        }
                    });
        }
        return out.size() > CashGapCauses.MAX_CAUSES ? List.copyOf(out.subList(0, CashGapCauses.MAX_CAUSES)) : out;
    }

    /** A cause and how likely it is: a lower rank is listed first. */
    private record Ranked(int rank, Cause cause) {}

    /**
     * Opening below zero: in the last {@link #LOOKBACK_DAYS} days before the date, a cash expense or a cash restock
     * larger than the cash the till took that day (it was most likely paid from savings or the bank), and records entered
     * after their day. Those of the day the cash went below zero come first.
     */
    private static List<Ranked> openingCauses(Signal s, Inputs in, LongFunction<String> money) {
        LocalDate from = in.date().minusDays(LOOKBACK_DAYS);
        LocalDate to = in.date().minusDays(1);
        List<Ranked> out = new ArrayList<>();
        for (Expense e : in.expenses()) {
            if (within(e.day(), from, to)
                    && e.amountMinor() > takings(in.book().days().get(e.day()))) {
                out.add(new Ranked(e.day().equals(s.since()) ? 0 : 1, expenseCause(s, e, in, money)));
            }
        }
        for (Restock r : in.restocks()) {
            if (within(r.purchasedOn(), from, to)
                    && r.amountMinor() > takings(in.book().days().get(r.purchasedOn()))) {
                out.add(new Ranked(r.purchasedOn().equals(s.since()) ? 0 : 1, restockCause(s, r, in, money)));
            }
        }
        for (Late l : late(in)) {
            if (within(l.day(), from, to)) {
                out.add(new Ranked(2, lateCause(s, l, money)));
            }
        }
        return out;
    }

    /**
     * The day's banking off what was expected. Banked less (a shortfall): a cash sale with the same total as a mobile
     * money sale of the day and no bigger than the gap (with the tolerance), which may have been paid by mobile money. Banked more (a surplus): a cash expense or cash
     * restock of the day that is exactly the difference or more than the day's cash takings, which may have been paid from
     * savings or the bank. Either way, records of the day entered later.
     */
    private static List<Ranked> bankedCauses(Signal s, Inputs in, LongFunction<String> money) {
        List<Ranked> out = new ArrayList<>();
        long gap = Math.abs(s.amountMinor());
        if (s.amountMinor() < 0) {
            List<Sale> mobile = new ArrayList<>(in.sales().stream()
                    .filter(x -> "mobile_money".equals(x.method()))
                    .toList());
            long tolerance = in.book().toleranceMinor();
            for (Sale cash : in.sales()) {
                // A cash sale bigger than the gap cannot explain it, however a mobile money sale matches it.
                if (!"cash".equals(cash.method()) || cash.totalMinor() > gap + tolerance) {
                    continue;
                }
                Sale match = mobile.stream()
                        .filter(m -> m.totalMinor() == cash.totalMinor())
                        .findFirst()
                        .orElse(null);
                if (match != null) {
                    mobile.remove(match);
                    out.add(new Ranked(
                            Math.abs(cash.totalMinor() - gap) <= tolerance ? 0 : 1,
                            saleCause(s, cash, match, in, money)));
                }
            }
        } else {
            long took = takings(in.book().days().get(in.date()));
            for (Expense e : in.expenses()) {
                if (e.day().equals(in.date()) && (e.amountMinor() == gap || e.amountMinor() > took)) {
                    out.add(new Ranked(e.amountMinor() == gap ? 0 : 1, expenseCause(s, e, in, money)));
                }
            }
            for (Restock r : in.restocks()) {
                if (r.purchasedOn().equals(in.date()) && (r.amountMinor() == gap || r.amountMinor() > took)) {
                    out.add(new Ranked(r.amountMinor() == gap ? 0 : 1, restockCause(s, r, in, money)));
                }
            }
        }
        for (Late l : late(in)) {
            if (l.day().equals(in.date())) {
                out.add(new Ranked(2, lateCause(s, l, money)));
            }
        }
        return out;
    }

    private static Ranked bankingNotRecorded(Signal s, Inputs in, LongFunction<String> money) {
        LocalDate last = in.book().lastBanked(in.date());
        // Told of the days it covers: the page opens past days too, more may have been banked since, and a banking
        // imported from
        // the history is named and never denied. Older ones than the days read are not seen, so the first live day is
        // named.
        LocalDate told = in.book().lastTold(in.date());
        long days = told == null ? 0 : ChronoUnit.DAYS.between(told, in.date());
        String words = (told == null
                        ? "From " + day(in.book().firstLive()) + " to " + day(in.date()) + " nothing was banked"
                        : "By " + day(in.date()) + " nothing had been banked for " + days
                                + (days == 1 ? " day" : " days") + ", since " + day(told))
                + ", and " + money.apply(s.amountMinor()) + " was waiting. If it was banked, record the banking.";
        return new Ranked(
                0,
                new Cause(
                        CashGapCauses.BANKING_NOT_RECORDED,
                        s.code(),
                        last,
                        s.amountMinor(),
                        "banking",
                        null,
                        null,
                        words));
    }

    private static Cause expenseCause(Signal s, Expense e, Inputs in, LongFunction<String> money) {
        String what = e.item() == null || e.item().isBlank() ? e.category() : e.item();
        return new Cause(
                CashGapCauses.CASH_EXPENSE_ON_SMALL_DAY,
                s.code(),
                e.day(),
                e.amountMinor(),
                "expense",
                e.id(),
                null,
                "An expense of " + money.apply(e.amountMinor()) + (what == null ? "" : " (" + what + ")") + " on "
                        + day(e.day()) + " is saved as paid from shop cash, "
                        + why(s, e.amountMinor(), in, e.day(), money)
                        + " If savings or the bank paid it, change Paid from.");
    }

    private static Cause restockCause(Signal s, Restock r, Inputs in, LongFunction<String> money) {
        return new Cause(
                CashGapCauses.CASH_RESTOCK_ON_SMALL_DAY,
                s.code(),
                r.purchasedOn(),
                r.amountMinor(),
                "restock",
                r.id(),
                null,
                "Stock of " + money.apply(r.amountMinor()) + " bought on " + day(r.purchasedOn()) + " ("
                        + r.purchaseNo() + ") is saved as paid in cash, "
                        + why(s, r.amountMinor(), in, r.purchasedOn(), money)
                        + " If the bank paid it, open the purchase and use Edit to change how it was paid.");
    }

    private static Cause saleCause(Signal s, Sale cash, Sale mobile, Inputs in, LongFunction<String> money) {
        return new Cause(
                CashGapCauses.CASH_SALE_LIKE_MOBILE_MONEY,
                s.code(),
                in.date(),
                cash.totalMinor(),
                "sale",
                cash.id(),
                null,
                "A cash sale of " + money.apply(cash.totalMinor()) + " (" + cash.saleNo()
                        + ") has the same amount as a mobile money sale that day (" + mobile.saleNo()
                        + "). If the customer paid by mobile money, open the sale and use Edit this sale to change how it"
                        + " was paid.");
    }

    private static Cause lateCause(Signal s, Late l, LongFunction<String> money) {
        String what = switch (l.kind()) {
            case "expense" -> "A cash expense of ";
            case "savings" -> "Savings of ";
            case "banking" -> "A banking of ";
            default -> "A cash restock of ";
        };
        return new Cause(
                CashGapCauses.ENTERED_LATE,
                s.code(),
                l.day(),
                l.amountMinor(),
                l.kind(),
                l.id(),
                l.enteredOn(),
                what + money.apply(l.amountMinor()) + " for " + day(l.day()) + " was entered on " + day(l.enteredOn())
                        + ", after the day. Check that it belongs to that day.");
    }

    /**
     * The late records the rules list: only those that take cash out of the drawer, entered more than {@link
     * #LATE_AFTER_DAYS} day after their day.
     */
    static List<Late> late(Inputs in) {
        return in.late().stream()
                .filter(l -> CASH_OUT_KINDS.contains(l.kind()))
                .filter(l -> l.enteredOn() != null && ChronoUnit.DAYS.between(l.day(), l.enteredOn()) > LATE_AFTER_DAYS)
                .toList();
    }

    /** Why the record is listed: more than the shop took in cash that day, else exactly what was banked above the expected. */
    private static String why(Signal s, long amount, Inputs in, LocalDate d, LongFunction<String> money) {
        long took = takings(in.book().days().get(d));
        if (amount <= took) {
            return "and it is exactly the " + money.apply(Math.abs(s.amountMinor()))
                    + " banked above what was expected.";
        }
        return took == 0
                ? "but the shop took no cash that day."
                : "but the shop took only " + money.apply(took) + " in cash that day.";
    }

    private static boolean within(LocalDate d, LocalDate from, LocalDate to) {
        return !d.isBefore(from) && !d.isAfter(to);
    }
}
