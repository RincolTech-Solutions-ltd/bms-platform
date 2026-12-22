package com.rincoltech.bms.retail.reports;

import java.time.LocalDate;
import java.util.List;
import java.util.NavigableMap;
import java.util.TreeMap;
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

    /**
     * Each day of {@code branchId} from {@code from} to {@code to} with cash expected or banked, oldest first (issue #1382), for
     * Where money is leaking: one expected amount a day, the cash book's own, against every banking of that day added up, late
     * ones too. The amount a banking keeps is a snapshot of the whole day's, so those are never added. Empty when the cash book
     * module is absent.
     */
    default NavigableMap<LocalDate, Banked> banked(UUID branchId, LocalDate from, LocalDate to) {
        return new TreeMap<>();
    }

    /**
     * @param expectedMinor what the day's records say should be banked, as they stand now
     * @param bankedMinor every banking of the day, less those voided
     * @param imported a record of the day came from the imported history, so the day is not judged
     * @param toleranceMinor how far off a banking may be by the business's own setting
     * @param withdrawnMinor cash drawn from the bank that day, less such withdrawals voided: banking it again makes up nothing
     */
    record Banked(long expectedMinor, long bankedMinor, boolean imported, long toleranceMinor, long withdrawnMinor) {}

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
