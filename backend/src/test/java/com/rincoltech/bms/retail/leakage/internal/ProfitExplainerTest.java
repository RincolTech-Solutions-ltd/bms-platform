package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.leakage.internal.LeakageApi.Line;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.CategoryProfit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ProfitPeriod;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Explain this without a database (issue #1152, ADR-195, FR-RET-137): the fixed sentences are facts and
 * figures only, at most five, each with its screen; a loss is written in words, never as a sign. Our code writes them all and no AI is asked (ADR-212). Every figure and name here is fabricated.
 */
class ProfitExplainerTest {

    static final LocalDate FROM = LocalDate.of(2026, 12, 1);
    static final LocalDate TO = LocalDate.of(2026, 12, 10);
    static final LocalDate PREVIOUS_FROM = LocalDate.of(2026, 11, 21);
    static final LocalDate PREVIOUS_TO = LocalDate.of(2026, 11, 30);

    static ProfitExplainer.Facts facts(ProfitPeriod now, ProfitPeriod before, CategoryProfit mover) {
        return new ProfitExplainer.Facts(FROM, TO, PREVIOUS_FROM, PREVIOUS_TO, "UGX", now, before, mover);
    }

    static final ProfitPeriod NOW = new ProfitPeriod(2_000_000, 1_400_000, 40, 200_000, 50_000, 500_000, 300_000);
    static final ProfitPeriod BEFORE = new ProfitPeriod(1_500_000, 1_000_000, 30, 100_000, 0, 0, 0);

    @Test
    void theFixedSentencesStateTheFiguresWithTheirScreens() {
        List<Line> lines = ProfitExplainer.sentences(facts(NOW, BEFORE, new CategoryProfit("Shoes", 300_000, 100_000)));
        assertThat(lines).extracting(Line::kind).containsExactly("profit", "sales", "expenses", "credit", "category");
        assertThat(lines.get(0).text())
                .isEqualTo("Profit from sales was UGX 600,000 from 1 Dec 2026 to 10 Dec 2026, against UGX 500,000"
                        + " from 21 Nov 2026 to 30 Nov 2026: up 20%.");
        assertThat(lines.get(1).text())
                .isEqualTo("Sales were UGX 2,000,000 on 40 sales, against UGX 1,500,000 on 30 sales; the margin"
                        + " was 30% against 33%.");
        assertThat(lines.get(2).text())
                .isEqualTo("Expenses were UGX 200,000 against UGX 100,000, and own use and damage came to UGX"
                        + " 50,000 at cost against UGX 0, so profit after them was UGX 350,000 against UGX"
                        + " 400,000.");
        assertThat(lines.get(3).text())
                .isEqualTo("UGX 500,000 of the sales were on credit and UGX 300,000 was collected on credit sales,"
                        + " so the money that came in from sales was UGX 200,000 less than the sales show.");
        assertThat(lines.get(4).text())
                .isEqualTo("The biggest change by category was Shoes: profit UGX 300,000 against UGX 100,000.");
        assertThat(lines)
                .extracting(Line::link)
                .containsExactly(
                        "/staff/retail/profit",
                        "/staff/retail/sales-analysis",
                        "/staff/retail/expenses-report",
                        "/staff/retail/credit-control",
                        "/staff/retail/margins");
        assertThat(lines).extracting(Line::text).noneMatch(t -> t.matches(".*[\\u2013\\u2014].*"));
    }

    /** Review of pull request #1383: money paid out for goods of a credit sale is part of the difference too. */
    @Test
    void withACreditSaleRefundedInMoneyNothingIsToldOfCredit() {
        ProfitPeriod n = new ProfitPeriod(550_000, 300_000, 11, 0, 0, 50_000, 0, true);
        assertThat(ProfitExplainer.sentences(facts(n, BEFORE, null)))
                .extracting(Line::kind)
                .doesNotContain("credit");
    }

    @Test
    void aPeriodWithOnlyGoodsTakenBackOrOwnUseIsNotEmpty() {
        List<Line> back = ProfitExplainer.sentences(
                facts(new ProfitPeriod(-50_000, -30_000, 0, 0, 0, 0, 0), ProfitPeriod.NONE, null));
        assertThat(back.getFirst().text())
                .isEqualTo(
                        "Profit from sales was a loss of UGX 20,000 from 1 Dec 2026 to 10 Dec 2026, against UGX 0 from"
                                + " 21 Nov 2026 to 30 Nov 2026.");
        assertThat(ProfitExplainer.sentences(facts(new ProfitPeriod(0, 0, 0, 0, 9_000, 0, 0), ProfitPeriod.NONE, null)))
                .extracting(Line::kind)
                .containsExactly("profit", "sales", "expenses");
    }

    @Test
    void aLossIsWrittenInWordsAndQuietPartsAreLeftOut() {
        ProfitPeriod loss = new ProfitPeriod(100_000, 150_000, 2, 0, 0, 0, 0);
        List<Line> lines = ProfitExplainer.sentences(facts(loss, BEFORE, null));
        assertThat(lines).extracting(Line::kind).containsExactly("profit", "sales", "expenses");
        assertThat(lines.get(0).text())
                .isEqualTo(
                        "Sales went from a profit of UGX 500,000 from 21 Nov 2026 to 30 Nov 2026 to a loss of UGX 50,000"
                                + " from 1 Dec 2026 to 10 Dec 2026.");
        assertThat(lines.get(1).text()).contains("the margin was 33% below cost against 33%");
        assertThat(lines.get(2).text())
                .isEqualTo("Expenses were UGX 0 against UGX 100,000, so profit after expenses was a loss of UGX"
                        + " 50,000 against UGX 400,000.");
        assertThat(String.join(" ", lines.stream().map(Line::text).toList())).doesNotContain("UGX -");
    }

    @Test
    void nothingRecordedSaysSoInOneLine() {
        ProfitExplainer.Facts none = facts(ProfitPeriod.NONE, ProfitPeriod.NONE, null);
        assertThat(none.empty()).isTrue();
        List<Line> lines = ProfitExplainer.sentences(none);
        assertThat(lines).hasSize(1);
        assertThat(lines.getFirst().text()).contains("no profit to explain yet");
    }

    @Test
    void theMoveIsWordedWithoutASign() {
        assertThat(ProfitExplainer.move(-5_000_000, 45_000_000)).isEmpty();
        assertThat(ProfitExplainer.move(1_000_000, 1)).isEmpty();
        assertThat(ProfitExplainer.move(0, 100)).isEqualTo(": down 100%");
        assertThat(ProfitExplainer.move(1_001, 1_000)).isEqualTo(": about the same");
        assertThat(ProfitExplainer.move(120, 100)).isEqualTo(": up 20%");
        assertThat(ProfitExplainer.move(88, 100)).isEqualTo(": down 12%");
        assertThat(ProfitExplainer.move(100, 100)).isEqualTo(": the same");
        assertThat(ProfitExplainer.move(100, 0)).isEmpty();
    }

    @Test
    void whatCost120000AndSoldFor100000Is17PercentBelowCost() {
        ProfitPeriod below = new ProfitPeriod(100_000, 120_000, 2, 0, 0, 0, 0);
        assertThat(ProfitExplainer.sentences(facts(below, below, null)).get(1).text())
                .endsWith("the margin was 17% below cost against 17% below cost.");
        // A loss too small to show as a percentage is not called below cost.
        ProfitPeriod hair = new ProfitPeriod(1_000_000, 1_000_001, 2, 0, 0, 0, 0);
        assertThat(ProfitExplainer.sentences(facts(hair, below, null)).get(1).text())
                .endsWith("the margin was 0% against 17% below cost.");
    }

    @Test
    void twoCategoriesThatMovedTheSameAreNotCalledTheBiggest() {
        ProfitExplainer.Facts tied = new ProfitExplainer.Facts(
                FROM, TO, PREVIOUS_FROM, PREVIOUS_TO, "UGX", NOW, NOW, new CategoryProfit("Shoes", 3_000, 1_000), true);
        assertThat(ProfitExplainer.sentences(tied).getLast().text())
                .startsWith("One of the biggest changes by category");
    }

    /** Zero, tiny and reversed figures: no sign, no share of a loss, nothing over the top (issue #1375). */
    @Test
    void oddFiguresNeverGiveASignOrAnImpossibleShare() {
        long[] odd = {0, 1, 999, 100_000, 120_000, 5_000_000};
        for (long sales : odd) {
            for (long cost : odd) {
                for (long earlier : odd) {
                    for (long credit : new long[] {-1, 0, 1, 700}) {
                        ProfitPeriod n = new ProfitPeriod(sales, cost, 1, cost, 1, 0, credit);
                        ProfitPeriod b = new ProfitPeriod(earlier, cost, 1, 0, 0, 0, 0);
                        for (Line l : ProfitExplainer.sentences(facts(n, b, null))) {
                            assertThat(l.text())
                                    .doesNotContain("-")
                                    .doesNotContain("0% below cost;")
                                    .doesNotContainPattern("down 1(0[1-9]|[1-9]\\d)%|down [2-9]\\d\\d%|\\d{4,}%")
                                    .doesNotContainPattern(
                                            "\\b0% below cost|[1-9]\\d\\d% below cost(?<!100% below cost)");
                        }
                    }
                }
            }
        }
    }
}
