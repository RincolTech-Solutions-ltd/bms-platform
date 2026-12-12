package com.rincoltech.bms.retail.cashbook.internal;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** FR-RET-18: the suggestion is the day's profit times the rate, half up, never below zero. Fabricated figures. */
class SavingsSuggestionTest {

    @Test
    void halfOfTheProfitAtTheDefaultRate() {
        assertThat(SavingsService.suggested(5_000, 5_000)).isEqualTo(2_500);
        assertThat(SavingsService.suggested(123_456, 5_000)).isEqualTo(61_728);
    }

    @Test
    void roundsHalfUp() {
        assertThat(SavingsService.suggested(5_001, 5_000)).isEqualTo(2_501);
        assertThat(SavingsService.suggested(1, 5_000)).isEqualTo(1);
        assertThat(SavingsService.suggested(3, 3_333)).isEqualTo(1);
        assertThat(SavingsService.suggested(7, 1_000)).isEqualTo(1);
    }

    @Test
    void aLossOrAZeroDayIsZero() {
        assertThat(SavingsService.suggested(-4_500, 5_000)).isZero();
        assertThat(SavingsService.suggested(0, 5_000)).isZero();
    }

    @Test
    void followsAChangedRate() {
        assertThat(SavingsService.suggested(10_000, 3_000)).isEqualTo(3_000);
        assertThat(SavingsService.suggested(10_000, 0)).isZero();
    }

    @Test
    void afterExpensesTheAvailableIsProfitLessExpensesNeverBelowZero() {
        assertThat(SavingsService.available(5_000, 3_000, false)).isEqualTo(2_000);
        assertThat(SavingsService.available(5_000, 7_000, false)).isZero();
        assertThat(SavingsService.available(5_000, 3_000)).isEqualTo(2_000);
    }

    @Test
    void beforeExpensesTheAvailableIsTheProfitAloneNeverBelowZero() {
        // Issue #1065: the Owner's basis "before" leaves the expenses out of the suggestion and the cap.
        assertThat(SavingsService.available(5_000, 3_000, true)).isEqualTo(5_000);
        assertThat(SavingsService.available(5_000, 7_000, true)).isEqualTo(5_000);
        assertThat(SavingsService.available(-1_000, 0, true)).isZero();
    }

    @Test
    void theSuggestionIsTheAvailableTimesTheRateNeverMoreThanTheAvailable() {
        assertThat(SavingsService.suggestedWithin(5_000, 3_000)).isEqualTo(1_500);
        assertThat(SavingsService.suggestedWithin(2_000, 1_250)).isEqualTo(250);
        assertThat(SavingsService.suggestedWithin(5_000, 10_000)).isEqualTo(5_000);
        // A rate stored above 100 percent before the screen existed is still clamped to the available amount.
        assertThat(SavingsService.suggestedWithin(5_000, 12_000)).isEqualTo(5_000);
        assertThat(SavingsService.suggestedWithin(0, 5_000)).isZero();
    }

    @Test
    void aRecordSavedBeforeTheRateAndBasisWereKeptReadsAsHalfAfterExpenses() {
        // Review of #1066: V166 leaves both NULL on every older record, the only rule there was.
        CashbookRepository.SavingsRow legacy = row(null, null);
        assertThat(legacy.rateBp()).isEqualTo(5_000);
        assertThat(legacy.beforeExpenses()).isFalse();
        CashbookRepository.SavingsRow kept = row(2_000, "before");
        assertThat(kept.rateBp()).isEqualTo(2_000);
        assertThat(kept.beforeExpenses()).isTrue();
        assertThat(row(3_000, "after").beforeExpenses()).isFalse();
    }

    private static CashbookRepository.SavingsRow row(Integer rateBp, String basis) {
        return new CashbookRepository.SavingsRow(
                java.util.UUID.randomUUID(),
                java.util.UUID.randomUUID(),
                java.time.LocalDate.of(2026, 12, 1),
                1_000,
                "UGX",
                1_000L,
                false,
                15_000,
                java.time.Instant.parse("2026-12-01T10:00:00Z"),
                java.util.UUID.randomUUID(),
                "Test User 01",
                null,
                false,
                null,
                rateBp,
                basis);
    }
}
