package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.ledger.LedgerAccounts;
import com.rincoltech.bms.core.ledger.PaymentMethods;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.Agg;
import com.rincoltech.bms.retail.purchasing.CashPurchases;
import com.rincoltech.bms.retail.reports.CashOnHand;
import com.rincoltech.bms.retail.sales.CashSales;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;
import java.util.NavigableMap;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * The derived read model of the cash book (ADR-022 decisions 9 and 10; chapter 6 section 6.11.5):
 * per branch and business date, never stored. Every record counts on its own date whether or not it
 * is voided later; a void shows as a separate line on the day its reversal is dated: the record's own
 * day (ADR-166, issue #1132), or the day the void was made for a void from before that rule or of a
 * closed month. A day's closing agrees with the ledger as of that day. This class applies no
 * permission: callers decide which fields a principal may see.
 */
@Component
class CashFigures implements CashOnHand {

    private final CashbookRepository repo;
    private final CashSales sales;
    private final CashPurchases purchases;
    private final LedgerAccounts ledger;
    private final PaymentMethods methods;
    private final CurrentTenant tenant;

    CashFigures(
            CashbookRepository repo,
            CashSales sales,
            CashPurchases purchases,
            LedgerAccounts ledger,
            PaymentMethods methods,
            CurrentTenant tenant) {
        this.repo = repo;
        this.sales = sales;
        this.purchases = purchases;
        this.ledger = ledger;
        this.methods = methods;
        this.tenant = tenant;
    }

    /** The expenses the drawer paid (issue #1134): the cash book's filter on {@code retail_expenses}. */
    static final String CASH_EXPENSE = " AND paid_from = 'cash'";

    /** {@link #CASH_EXPENSE} on the record's alias {@code t} of {@code CashbookRepository.sumByVoidDate}. */
    static final String CASH_EXPENSE_VOID = " AND t.paid_from = 'cash'";

    /** One branch and day. Amounts are minor units. */
    record Day(
            LocalDate date,
            long cashTakings,
            long cashSaleVoids,
            long totalSold,
            long cashPurchases,
            long savings,
            long savingsVoids,
            long expenses,
            long expenseVoids,
            long advancesOut,
            long advanceVoids,
            long repaymentsIn,
            long repaymentVoids,
            long withdrawalsIn,
            long withdrawalVoids,
            long banked,
            long bankingVoids,
            boolean historical) {

        /**
         * Takings less cash sale voids, expenses and advances paid out, plus cash repayments, with the
         * expense, advance and repayment voids of the day: before cash purchases and before savings,
         * so it carries no cost and no profit.
         */
        long cashExpected() {
            return cashTakings
                    - cashSaleVoids
                    - expenses
                    - advancesOut
                    + repaymentsIn
                    + expenseVoids
                    + advanceVoids
                    - repaymentVoids;
        }

        /** The expected amount to bank: {@link #cashExpected()} less cash purchases and savings (and the savings voids). */
        long expectedToBank() {
            return cashExpected() - cashPurchases - savings + savingsVoids;
        }

        /** Banked on the day's own records, less the bankings voided on the day. */
        long bankedNet() {
            return banked - bankingVoids;
        }

        /** The net movement of cash on hand the listed lines explain. */
        long movement() {
            return expectedToBank() - bankedNet() + withdrawalsIn - withdrawalVoids;
        }
    }

    /** A day with the ledger's cash position, for the daily summary. */
    record Position(Day day, long openingMinor, long closingMinor, long otherMovementsMinor) {}

    private static long get(Map<LocalDate, Agg> m, LocalDate d) {
        return m.getOrDefault(d, Agg.ZERO).sum();
    }

    private static boolean hist(Map<LocalDate, Agg> m, LocalDate d) {
        return m.getOrDefault(d, Agg.ZERO).historical();
    }

    /** Every day in {@code from} to {@code to} on which the branch has any cash movement, oldest first. */
    NavigableMap<LocalDate, Day> days(UUID branch, LocalDate from, LocalDate to) {
        ZoneId zone = tenant.profile().timezone();
        Map<LocalDate, CashSales.Day> s = sales.days(branch, from, to, zone);
        Map<LocalDate, Long> p = purchases.byDay(branch, from, to);
        Set<LocalDate> historicalPurchases = purchases.historicalDays(branch, from, to);
        Map<LocalDate, Agg> savings =
                repo.sumByDate("retail_daily_savings", "business_date", "amount_minor", "", branch, from, to);
        // Issue #1134 (ADR-167): only an expense paid from the drawer moves the till; savings and bank ones do not.
        Map<LocalDate, Agg> expenses =
                repo.sumByDate("retail_expenses", "business_date", "amount_minor", CASH_EXPENSE, branch, from, to);
        Map<LocalDate, Agg> advances =
                repo.sumByDate("retail_advances", "business_date", "principal_minor", "", branch, from, to);
        Map<LocalDate, Agg> repayments = repo.sumByDate(
                "retail_advance_repayments", "paid_on", "amount_minor", " AND method = 'cash'", branch, from, to);
        Map<LocalDate, Agg> withdrawals =
                repo.sumByDate("retail_cash_withdrawals", "business_date", "amount_minor", "", branch, from, to);
        Map<LocalDate, Agg> bankings =
                repo.sumByDate("retail_cash_bankings", "business_date", "amount_minor", "", branch, from, to);
        Map<LocalDate, Long> savingsVoids =
                repo.sumByVoidDate("retail_daily_savings", "amount_minor", "", branch, from, to, zone);
        Map<LocalDate, Long> expenseVoids =
                repo.sumByVoidDate("retail_expenses", "amount_minor", CASH_EXPENSE_VOID, branch, from, to, zone);
        Map<LocalDate, Long> advanceVoids =
                repo.sumByVoidDate("retail_advances", "principal_minor", "", branch, from, to, zone);
        Map<LocalDate, Long> repaymentVoids = repo.sumByVoidDate(
                "retail_advance_repayments", "amount_minor", " AND t.method = 'cash'", branch, from, to, zone);
        Map<LocalDate, Long> withdrawalVoids =
                repo.sumByVoidDate("retail_cash_withdrawals", "amount_minor", "", branch, from, to, zone);
        Map<LocalDate, Long> bankingVoids =
                repo.sumByVoidDate("retail_cash_bankings", "amount_minor", "", branch, from, to, zone);

        Set<LocalDate> dates = new TreeSet<>();
        dates.addAll(s.keySet());
        dates.addAll(p.keySet());
        dates.addAll(savings.keySet());
        dates.addAll(expenses.keySet());
        dates.addAll(advances.keySet());
        dates.addAll(repayments.keySet());
        dates.addAll(withdrawals.keySet());
        dates.addAll(bankings.keySet());
        dates.addAll(savingsVoids.keySet());
        dates.addAll(expenseVoids.keySet());
        dates.addAll(advanceVoids.keySet());
        dates.addAll(repaymentVoids.keySet());
        dates.addAll(withdrawalVoids.keySet());
        dates.addAll(bankingVoids.keySet());

        NavigableMap<LocalDate, Day> out = new TreeMap<>();
        for (LocalDate d : dates) {
            CashSales.Day sd = s.get(d);
            out.put(
                    d,
                    new Day(
                            d,
                            sd == null ? 0 : sd.cashTakingsMinor(),
                            sd == null ? 0 : sd.cashSaleVoidsMinor(),
                            sd == null ? 0 : sd.totalSoldMinor(),
                            p.getOrDefault(d, 0L),
                            get(savings, d),
                            savingsVoids.getOrDefault(d, 0L),
                            get(expenses, d),
                            expenseVoids.getOrDefault(d, 0L),
                            get(advances, d),
                            advanceVoids.getOrDefault(d, 0L),
                            get(repayments, d),
                            repaymentVoids.getOrDefault(d, 0L),
                            get(withdrawals, d),
                            withdrawalVoids.getOrDefault(d, 0L),
                            get(bankings, d),
                            bankingVoids.getOrDefault(d, 0L),
                            (sd != null && sd.hasHistorical())
                                    || historicalPurchases.contains(d)
                                    || hist(savings, d)
                                    || hist(expenses, d)
                                    || hist(advances, d)
                                    || hist(repayments, d)
                                    || hist(withdrawals, d)
                                    || hist(bankings, d)));
        }
        return out;
    }

    /** One day, including a day with no movement at all (every figure zero). */
    Day day(UUID branch, LocalDate date) {
        Day found = days(branch, date, date).get(date);
        return found != null ? found : new Day(date, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, false);
    }

    /**
     * The ledger's cash on hand for the branch around each of the given days: opening is the
     * balance at the end of the previous day, closing is the listed movements added to it, and
     * the remainder to the balance at the end of the day is {@code otherMovements} (a manual
     * journal or an unlisted source), never hidden. The till is {@link #accounts}: the seeded one and
     * the one the branch's cash is mapped to (ADR-105), so a day before a remap reads as it did.
     */
    Map<LocalDate, Position> positions(UUID branch, NavigableMap<LocalDate, Day> days, LocalDate from, LocalDate to) {
        long base = 0;
        Map<LocalDate, Long> movement = new TreeMap<>();
        for (String till : accounts("cash_on_hand", branch)) {
            base += ledger.balanceByBranch(till, from.minusDays(1)).getOrDefault(branch, 0L);
            ledger.movementByDay(till, branch, from, to).forEach((d, m) -> movement.merge(d, m, Long::sum));
        }
        Map<LocalDate, Position> out = new TreeMap<>();
        long running = base;
        for (LocalDate d = from; !d.isAfter(to); d = d.plusDays(1)) {
            long opening = running;
            long ledgerMove = movement.getOrDefault(d, 0L);
            running += ledgerMove;
            Day day = days.get(d);
            if (day == null) {
                continue;
            }
            long closing = opening + day.movement();
            out.put(d, new Position(day, opening, closing, running - closing));
        }
        return out;
    }

    /** Cumulative expected less banked over the branch's live days up to each day; imported days carry none. */
    Map<LocalDate, Long> unbankedRunning(UUID branch, LocalDate firstLive, NavigableMap<LocalDate, Day> days) {
        Map<LocalDate, Long> out = new TreeMap<>();
        if (firstLive == null) {
            return out;
        }
        long running = 0;
        for (Day d : days.values()) {
            if (d.date().isBefore(firstLive) || d.historical()) {
                continue;
            }
            running += d.expectedToBank() - d.bankedNet();
            out.put(d.date(), running);
        }
        return out;
    }

    @Override
    public long at(UUID branchId, LocalDate day) {
        return cashOnHand(branchId, day);
    }

    /** The cash on hand now, from the ledger, for one branch, over {@link #accounts} of the till. */
    long cashOnHand(UUID branch, LocalDate asOf) {
        return accounts("cash_on_hand", branch).stream()
                .mapToLong(till -> ledger.balanceByBranch(till, asOf).getOrDefault(branch, 0L))
                .sum();
    }

    /** The balance across every branch, from the ledger, over {@link #accounts} of the bank the branch banks into. */
    long bankBalance(UUID branch, LocalDate asOf) {
        return accounts("bank", branch).stream()
                .flatMap(bank -> ledger.balanceByBranch(bank, asOf).values().stream())
                .mapToLong(Long::longValue)
                .sum();
    }

    /**
     * Issue #1134 (ADR-167 decision 10), issue #1138: whether a void that takes {@code amountMinor} out of the shop's savings
     * or the bank, with its reversal dated {@code postedOn} (the record's own day or today, ADR-166), would newly push that
     * balance below zero at the end of any day from {@code postedOn} to {@code today}: a back-dated reversal lowers every
     * later day too, and money spent in between must not go negative. A balance already below zero on a day (a bank with no
     * opening balance entered) is not this void's doing, so that day never blocks the void. One balance read at {@code
     * postedOn}, then the ledger's per-day movements walked forward to {@code today}: the number of reads does not grow with how
     * far back the void goes.
     */
    boolean voidWouldOverdraw(
            CashPostings.PaidFrom source, UUID branch, LocalDate postedOn, LocalDate today, long amountMinor) {
        LocalDate last = today.isBefore(postedOn) ? postedOn : today;
        long held;
        Map<LocalDate, Long> movement = new TreeMap<>();
        if (source == CashPostings.PaidFrom.SAVINGS) {
            held = savingsBalance(branch, postedOn);
            if (postedOn.isBefore(last)) {
                movement.putAll(ledger.movementByDay("savings_reserve", branch, postedOn.plusDays(1), last));
            }
        } else {
            // The bank is one balance across every branch: walk the movements of each branch that has an entry by then.
            held = 0;
            for (String bank : accounts("bank", branch)) {
                held += ledger.balanceByBranch(bank, postedOn).values().stream()
                        .mapToLong(Long::longValue)
                        .sum();
                if (postedOn.isBefore(last)) {
                    for (UUID each : ledger.balanceByBranch(bank, last).keySet()) {
                        ledger.movementByDay(bank, each, postedOn.plusDays(1), last)
                                .forEach((d, m) -> movement.merge(d, m, Long::sum));
                    }
                }
            }
        }
        for (LocalDate d = postedOn; !d.isAfter(last); d = d.plusDays(1)) {
            held += movement.getOrDefault(d, 0L);
            if (held >= 0 && held - amountMinor < 0) {
                return true;
            }
        }
        return false;
    }

    /** Issue #1134 (ADR-167): the shop's savings reserve, from the ledger, as of the end of {@code asOf}. */
    long savingsBalance(UUID branch, LocalDate asOf) {
        return ledger.balanceByBranch("savings_reserve", asOf).getOrDefault(branch, 0L);
    }

    /**
     * ADR-105: the seeded account and every account the method was ever mapped to at the branch, so a remap moves no past
     * figure. Money left on an earlier till keeps counting until the business moves it with a journal, which nets to nothing.
     */
    private Set<String> accounts(String seededKey, UUID branch) {
        return methods.accountRefsEverUsed(seededKey.equals("bank") ? "bank" : "cash", branch);
    }
}
