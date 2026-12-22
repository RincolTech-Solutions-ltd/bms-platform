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
                        + " so the cash that came in was UGX 200,000 less than the sales show.");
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

    @Test
    void aLossIsWrittenInWordsAndQuietPartsAreLeftOut() {
        ProfitPeriod loss = new ProfitPeriod(100_000, 150_000, 2, 0, 0, 0, 0);
        List<Line> lines = ProfitExplainer.sentences(facts(loss, BEFORE, null));
        assertThat(lines).extracting(Line::kind).containsExactly("profit", "sales", "expenses");
        assertThat(lines.get(0).text())
                .startsWith("Profit from sales was a loss of UGX 50,000 from")
                .contains("down 110%");
        assertThat(lines.get(1).text()).contains("the margin was 50% below cost against 33%");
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
        assertThat(ProfitExplainer.move(-5_000_000, 45_000_000)).isEqualTo(": down 111%");
        assertThat(ProfitExplainer.move(120, 100)).isEqualTo(": up 20%");
        assertThat(ProfitExplainer.move(88, 100)).isEqualTo(": down 12%");
        assertThat(ProfitExplainer.move(100, 100)).isEqualTo(": about the same");
        assertThat(ProfitExplainer.move(100, 0)).isEmpty();
    }
}
