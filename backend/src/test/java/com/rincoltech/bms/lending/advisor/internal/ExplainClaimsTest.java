package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.lending.insights.LendingPerformance.ExpenseKind;
import com.rincoltech.bms.lending.insights.LendingPerformance.Figures;
import com.rincoltech.bms.lending.insights.LendingPerformance.Officer;
import com.rincoltech.bms.lending.insights.LendingPerformance.PeriodFacts;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** A sentence of Explain this passes only when every claim in it is a figure's (issue #1375, ADR-212). Figures are made up. */
class ExplainClaimsTest {

    /** Net income fell from UGX 900,000 to UGX 400,000: interest down 300,000, write-offs up 200,000, expenses down 50,000. */
    private static final ExplainClaims FELL = claims(
            new Figures(1_200_000, 100_000, 0, 0, 200_000, 700_000, 5_000_000, 3_000_000, 12),
            new Figures(1_500_000, 100_000, 50_000, 0, 0, 750_000, 4_000_000, 3_500_000, 15),
            800_000);

    /** Net income is a loss of UGX 60,000, from a profit of UGX 40,000. */
    private static final ExplainClaims LOSS = claims(
            new Figures(200_000, 0, 0, 0, 0, 260_000, 900_000, 0, 0),
            new Figures(210_000, 0, 0, 0, 0, 170_000, 800_000, 100_000, 1),
            800_000);

    private static ExplainClaims claims(Figures now, Figures before, long arrearsNow) {
        LocalDate from = LocalDate.of(2026, 11, 1);
        return new ExplainClaims(new PeriodFacts(
                from,
                LocalDate.of(2026, 11, 30),
                from.minusMonths(1),
                LocalDate.of(2026, 10, 31),
                "UGX",
                now,
                before,
                List.of(new ExpenseKind("Made-up account", null, 90_000)),
                800_000L,
                600_000L,
                arrearsNow,
                9,
                List.of(
                        new Officer(new UUID(0, 1), 3_000_000, 2_000_000, 500_000, 40),
                        new Officer(new UUID(0, 2), 1_500_000, 2_100_000, 300_000, 30))));
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "Net income fell by UGX 500,000 (56 percent) to UGX 400,000 from UGX 900,000.",
                "Net income was UGX 400,000, down from UGX 900,000 in the period before.",
                "Net income moved from UGX 900,000 before to UGX 400,000.",
                "Net income fell by UGX 500,000 to UGX 400,000, mainly because interest collected fell and loans written off"
                        + " rose.",
                "Net income fell mainly because interest collected fell by UGX 300,000 and UGX 200,000 was written off.",
                "Gross income fell by UGX 350,000 to UGX 1,300,000, while expenses fell by UGX 50,000 to UGX 700,000.",
                "Fees collected stayed at UGX 100,000 and no penalties were collected, against UGX 50,000 before.",
                "Cash collected rose by UGX 1,000,000 to UGX 5,000,000, which is not income because it includes principal"
                        + " coming back.",
                "Money lent out fell by UGX 500,000 to UGX 3,000,000 across 12 loans, against 15 loans before.",
                "Arrears rose by UGX 200,000 (33 percent) to UGX 800,000 across 9 loans.",
                "Officer A collected UGX 3,000,000, up from UGX 2,000,000, and has UGX 500,000 in arrears.",
                "Officer B's cash collected fell from UGX 2,100,000 to UGX 1,500,000, while Officer A's rose from UGX"
                        + " 2,000,000 to UGX 3,000,000.",
                "Officer A has 40 active loans.",
                "Worth a look: Officer A holds the most arrears, UGX 500,000.",
                "Worth a look: Officer B's cash collected fell the most, by UGX 600,000.",
                "Worth a look: arrears rose by UGX 200,000 to UGX 800,000."
            })
    void aTrueSentencePassesInSeveralWordings(String sentence) {
        assertThat(FELL.broken(sentence)).isNull();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                // rose and fell reversed
                "Net income rose by UGX 500,000 (56 percent) to UGX 400,000.",
                "Net income rose from UGX 400,000 to UGX 900,000.",
                "Net income was UGX 400,000, up from UGX 900,000.",
                "Net income climbed to UGX 400,000.",
                "A rise in net income of UGX 500,000.",
                // the periods swapped
                "Net income fell from UGX 400,000 to UGX 900,000.",
                "Net income was UGX 900,000, against UGX 400,000 before.",
                "Cash collected was UGX 4,000,000.",
                "Money lent out was UGX 3,000,000 across 15 loans.",
                // a change told as the figure, and the figure as a change
                "Net income was UGX 500,000.",
                "Net income fell by UGX 400,000.",
                "Net income fell by UGX 500,000 (33 percent).",
                // two labels swapped
                "Interest collected was UGX 700,000 and expenses were UGX 1,200,000.",
                "Arrears are UGX 3,000,000.",
                // two officers swapped
                "Officer A collected UGX 1,500,000 and Officer B collected UGX 3,000,000.",
                "Officer B has UGX 500,000 in arrears.",
                "Officer A's cash collected fell from UGX 2,100,000 to UGX 1,500,000.",
                // a profit called a loss
                "Net income was a loss of UGX 400,000.",
                "Net income fell to a loss.",
                // a count that belongs to something else
                "Officer A holds UGX 500,000 in arrears across 40 loans.",
                "Arrears are UGX 800,000 across 12 loans.",
                // reasons our code did not find
                "Net income fell because expenses fell.",
                "Net income fell mainly because loans written off rose and interest collected fell.",
                "Expenses fell by UGX 50,000, so net income fell by UGX 500,000.",
                "Arrears rose because Officer A collected UGX 3,000,000.",
                // ranks, firsts and opinions
                "The biggest change was in cash collected.",
                "Expenses fell the most.",
                "Officer B holds the most arrears, UGX 300,000.",
                "Officer A's cash collected fell the most.",
                "Worth a look: cash collected rose by UGX 1,000,000.",
                "Worth a look: Officer B has UGX 300,000 in arrears.",
                "Loans worth UGX 200,000 were written off for the first time.",
                "Officer B always collects less.",
                "Officer B never collected UGX 1,500,000.",
                "Officer B did badly.",
                "Net income did not fall.",
                // zero
                "No interest was collected.",
                "Nothing was written off in either period.",
                "No penalties were collected in either period.",
                // nothing named
                "It was UGX 400,000."
            })
    void aSentenceThatCannotBeTiedToItsFigureIsRefused(String sentence) {
        assertThat(FELL.broken(sentence)).as(sentence).isNotNull();
    }

    @Test
    void aLossIsToldAsALossAndADroppedMinusIsRefused() {
        for (String told : List.of(
                "Net income fell by UGX 100,000 to a loss of UGX 60,000.",
                "Net income fell from UGX 40,000 to a net loss of UGX 60,000.",
                "Net income was minus UGX 60,000.",
                "Net income was -UGX 60,000, down from UGX 40,000.")) {
            assertThat(LOSS.broken(told)).as(told).isNull();
        }
        for (String told : List.of(
                "Net income fell by UGX 100,000 to UGX 60,000.",
                "Net income was UGX 60,000.",
                "Net income was a profit of UGX 60,000.",
                "Net income was UGX 40,000, against a loss of UGX 60,000 before.")) {
            assertThat(LOSS.broken(told)).as(told).isNotNull();
        }
    }

    /** A period that ended a while ago has two arrears: at its end, and today's, whose loans are counted. */
    @Test
    void theArrearsOfAPastPeriodAreNotTodays() {
        ExplainClaims past =
                claims(new Figures(1, 0, 0, 0, 0, 0, 1, 0, 0), new Figures(1, 0, 0, 0, 0, 0, 1, 0, 0), 700_000);
        assertThat(
                        past.broken(
                                "Arrears rose by UGX 200,000 to UGX 800,000, and UGX 700,000 is in arrears now across 9 loans."))
                .isNull();
        assertThat(past.broken("Arrears rose by UGX 200,000 to UGX 800,000 across 9 loans."))
                .isNotNull();
        assertThat(past.broken("Arrears rose to UGX 700,000.")).isNotNull();
    }

    /** What the model is given to choose from is what the check accepts. */
    @Test
    void theFindingsAreOnesTheCheckAccepts() {
        assertThat(FELL.findings().lines())
                .containsExactly(
                        "Why: net income fell mainly because interest collected fell and loans written off rose.",
                        "Why: gross income fell mainly because interest collected fell and penalties collected fell.",
                        "Worth a look: arrears rose.",
                        "Worth a look: loans written off rose.",
                        "Worth a look: Officer A holds the most arrears.",
                        "Worth a look: Officer B's cash collected fell the most.");
        FELL.findings()
                .lines()
                .forEach(l ->
                        assertThat(FELL.broken(l.replace("Why: ", ""))).as(l).isNull());
    }

    /** A fee of a hundredth is no second reason to offer beside the main one. */
    @Test
    void aSecondReasonIsOfferedOnlyWhenItWeighsSomething() {
        ExplainClaims c = claims(
                new Figures(100_000, 990, 0, 0, 0, 0, 1, 0, 0),
                new Figures(200_000, 1_990, 0, 0, 0, 0, 1, 0, 0),
                800_000);
        assertThat(c.findings()).startsWith("Why: net income fell mainly because interest collected fell.\n");
    }
}
