package com.rincoltech.bms.retail.reports;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * The cash book's figures of one shop and day, for {@link EveningFigures} (issue #1144, ADR-170). Declared here and
 * implemented by {@code retail.cashbook}, which already depends on this module, so the evening report reaches the cash book's
 * own read model without any module but the importer depending on the cash book (ADR-022 decision 1). Reads no principal.
 */
public interface ShopDayCash {

    /** The cash book's day of {@code branchId}, or {@link Cash#NONE} when nothing was recorded. */
    Cash of(UUID branchId, LocalDate date);

    /**
     * The expenses (not voided) of {@code branchId} from {@code from} to {@code to}, both included, for Ask your shop (issue
     * #1148, ADR-176), with the currency the expenses report labels them in. The cash book answers it in one query for the
     * whole period; this default, day by day and with no currency of its own, serves only the stand-in used when the cash
     * book module is absent.
     */
    default Spent expenses(UUID branchId, LocalDate from, LocalDate to) {
        long sum = 0;
        for (LocalDate d = from; !d.isAfter(to); d = d.plusDays(1)) {
            sum = Math.addExact(sum, of(branchId, d).expensesMinor());
        }
        return new Spent(sum, null);
    }

    /** The banking tolerance of the business (ADR-022 decision 10); none when the cash book module is absent. */
    default long toleranceMinor() {
        return 0;
    }

    /**
     * The cash of {@code branchId} not banked by the end of {@code today}, and how it is usually banked since {@code from}, for Where
     * money is leaking (issue #1382). Null when the cash book module is absent.
     */
    default NotBanked notBanked(UUID branchId, LocalDate from, LocalDate today) {
        return null;
    }

    /**
     * @param heldMinor the ledger's cash on hand, the closing cash of the Cash summary
     * @param lastBanking the latest day with a banking recorded in the app that stands; null when none was, whatever was imported
     * @param bankings the days with one since {@code from}, oldest first
     * @param takingDays the days since {@code from} and before today that took cash, imported ones left out
     * @param takingsMinor what they took, less the cash sales cancelled or refunded on them
     */
    record NotBanked(
            long heldMinor, LocalDate lastBanking, List<LocalDate> bankings, int takingDays, long takingsMinor) {}

    /** Expenses over a period in integer minor units, and the expenses report's currency ({@code null} when unknown). */
    record Spent(long expensesMinor, String currency) {}

    /**
     * As the cash summary and the expenses report read them: the expenses by category (not voided), savings set aside and
     * banked net of the voids dated that day, the cash expected in the drawer and the amount expected to bank.
     */
    record Cash(
            long expensesMinor,
            List<Expense> expenses,
            long savingsMinor,
            long cashExpectedMinor,
            long expectedToBankMinor,
            long bankedMinor) {

        public static final Cash NONE = new Cash(0, List.of(), 0, 0, 0, 0);

        public Cash {
            expenses = List.copyOf(expenses);
        }
    }

    record Expense(String category, long amountMinor) {}
}
