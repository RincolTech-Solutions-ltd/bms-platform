package com.rincoltech.bms.lending.watch.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The thresholds of the checks that compare a group or a person with the business (ADR-193 decision 2, FR-INS-10), the
 * ranking by the money at risk with one finding per loan, and the plain words. Pure: the queries feed these from the
 * database, {@code LoanWatchIT} proves that end to end. Every id and amount is fabricated.
 */
class WatchChecksTest {

    static final UUID P1 = UUID.fromString("00000000-0000-4000-8000-0000000000c1");
    static final UUID P2 = UUID.fromString("00000000-0000-4000-8000-0000000000c2");
    static final UUID B1 = UUID.fromString("00000000-0000-4000-8000-0000000000d1");
    static final LocalDate AUG = LocalDate.of(2026, 8, 1);

    @Test
    void aVintageNeedsThreeLoansTwoBehindAFifthAndTwiceTheBusinesssShare() {
        // 3 of 4 behind against 3 of 14 for the business: fires.
        List<Finding> found = WatchQueries.vintageFindings(
                List.of(
                        new WatchQueries.Vintage(P1, B1, AUG, 4, 3, 300_000),
                        new WatchQueries.Vintage(P2, B1, AUG.minusMonths(2), 10, 0, 0)),
                "UGX");
        assertThat(found).hasSize(1);
        assertThat(Finding.render(found.get(0).template(), t -> t.substring(0, 1)))
                .isEqualTo("Loans of p at b given out in Aug 2026: 3 of 4 are behind on payments (75%), against"
                        + " 21% of all loans given out in the last 12 months. UGX 300,000 is owed on"
                        + " them.");
        // The whole book in one group: nothing to compare with.
        assertThat(WatchQueries.vintageFindings(List.of(new WatchQueries.Vintage(P1, B1, AUG, 4, 3, 300_000)), "UGX"))
                .isEmpty();
        // Only one behind; or behind at the business's own rate.
        assertThat(WatchQueries.vintageFindings(
                        List.of(
                                new WatchQueries.Vintage(P1, B1, AUG, 4, 1, 100_000),
                                new WatchQueries.Vintage(P2, B1, AUG, 10, 0, 0)),
                        "UGX"))
                .isEmpty();
        assertThat(WatchQueries.vintageFindings(
                        List.of(
                                new WatchQueries.Vintage(P1, B1, AUG, 4, 2, 200_000),
                                new WatchQueries.Vintage(P2, B1, AUG, 10, 5, 500_000)),
                        "UGX"))
                .isEmpty();
    }

    @Test
    void anOfficerIsNotedFifteenPointsBelowTheBusinessOrWithTwoEarlyDefaults() {
        UUID low = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
        UUID good = UUID.fromString("00000000-0000-4000-8000-0000000000a2");
        Map<UUID, WatchQueries.Officer> by = new LinkedHashMap<>();
        by.put(low, officer(400_000, 100_000, 0));
        by.put(good, officer(500_000, 500_000, 0));
        assertThat(WatchQueries.officerFindings(by, Set.of(), "UGX")).hasSize(1);
        // Close to the business: quiet.
        by.put(low, officer(400_000, 330_000, 0));
        assertThat(WatchQueries.officerFindings(by, Set.of(), "UGX")).isEmpty();
        // Two loans given out lately already a month late: noted, whatever the collections.
        by.put(low, officer(400_000, 400_000, 2));
        List<Finding> early = WatchQueries.officerFindings(by, Set.of(), "UGX");
        assertThat(early).hasSize(1);
        assertThat(early.get(0).template())
                .contains("2 loans they gave out in the last 6 months are already over 30 days");
        // One of ours, there to set the business up: no fact is told of them, though their loans count for the
        // business.
        assertThat(WatchQueries.officerFindings(by, Set.of(low), "UGX")).isEmpty();
        by.put(low, officer(400_000, 100_000, 0));
        assertThat(WatchQueries.officerFindings(by, Set.of(low), "UGX")).isEmpty();
    }

    static WatchQueries.Officer officer(long due, long paid, long early) {
        WatchQueries.Officer o = new WatchQueries.Officer();
        o.due = due;
        o.paid = paid;
        o.early = early;
        o.earlyOwed = early * 100_000;
        return o;
    }

    @Test
    void receiptsReversedAreNotedAtTwiceTheBusinesssShare() {
        UUID a = UUID.fromString("00000000-0000-4000-8000-0000000000e1");
        UUID b = UUID.fromString("00000000-0000-4000-8000-0000000000e2");
        assertThat(WatchQueries.reversedFindings(
                        List.of(new WatchQueries.Cashier(a, 6, 3, 150_000), new WatchQueries.Cashier(b, 10, 0, 0)),
                        "UGX"))
                .hasSize(1);
        // Both at the same share: quiet.
        assertThat(WatchQueries.reversedFindings(
                        List.of(
                                new WatchQueries.Cashier(a, 10, 2, 100_000),
                                new WatchQueries.Cashier(b, 10, 2, 100_000)),
                        "UGX"))
                .isEmpty();
        // One reversal is never a pattern.
        assertThat(WatchQueries.reversedFindings(List.of(new WatchQueries.Cashier(a, 3, 1, 50_000)), "UGX"))
                .isEmpty();
    }

    @Test
    void findingsAreRankedByTheMoneyAtRiskWithOneFindingPerLoan() {
        UUID loan = UUID.fromString("00000000-0000-4000-8000-0000000000b1");
        List<Finding> ranked = WatchService.rank(List.of(
                new Finding("several_loans", "risk", "low", "m", 50_000, 2, "member", loan),
                new Finding("no_guarantor", "risk", "medium", "x", 800_000, 1, "loan", loan),
                new Finding("above_limit", "risk", "high", "y", 800_000, 1, "loan", loan),
                new Finding("officer_facts", "officer", "medium", "z", 900_000, 3, "insights", null),
                new Finding("vintage_arrears", "trend", "high", "w", 900_000, 3, "insights", null)));
        assertThat(ranked)
                .extracting(Finding::kind)
                .containsExactly("vintage_arrears", "officer_facts", "above_limit", "several_loans");
    }

    @Test
    void theWordsArePlain() {
        assertThat(Words.money(1_250_000, "UGX")).isEqualTo("UGX 1,250,000");
        assertThat(Words.day(LocalDate.of(2026, 9, 3))).isEqualTo("3 Sep");
        assertThat(Words.month(LocalDate.of(2026, 9, 1))).isEqualTo("Sep 2026");
        assertThat(Words.percent(3, 14)).isEqualTo(21);
        assertThat(Words.percent(1, 2)).isEqualTo(50);
        assertThat(Words.percent(5, 0)).isZero();
        assertThat(Words.late(0)).isEqualTo("on time");
        assertThat(Words.late(1)).isEqualTo("1 day late");
        assertThat(Words.list(List.of("a", "b", "c"))).isEqualTo("a, b and c");
    }

    /** Every kind has something to do next: an action, with no figure, dash or word of blame in it (ADR-212). */
    @Test
    void everyKindHasANextStepThatClaimsNothing() {
        for (String kind : List.of(
                "first_miss",
                "paying_later",
                "ending_with_balance",
                "vintage_arrears",
                "officer_facts",
                "receipts_reversed",
                "back_dated_receipts",
                "repeat_reschedules",
                "several_loans",
                "above_limit",
                "no_guarantor")) {
            assertThat(Words.nextStep(kind))
                    .as(kind)
                    .startsWith("Next: ")
                    .endsWith(".")
                    .doesNotContainPattern("\\d|[\\u2012-\\u2015]|(?i)steal|theft|fraud|lazy|careless|fault");
        }
    }
}
