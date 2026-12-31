package com.rincoltech.bms.retail.evening.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import com.rincoltech.bms.retail.evening.internal.EveningApi.ShopDay;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The evening report's words and sums (FR-RET-121, issue #1144): money, changes, the all-shops total and the WhatsApp caption. */
class EveningTextTest {

    @Test
    void moneyIsTheCodeThenGroupedDigitsWithAMinusSignWhenNegative() {
        assertThat(EveningText.money("UGX", 125_000)).isEqualTo("UGX 125,000");
        assertThat(EveningText.money("UGX", 0)).isEqualTo("UGX 0");
        assertThat(EveningText.money("UGX", -5_000)).isEqualTo("-UGX 5,000");
    }

    @Test
    void aChangeIsInWholePercentRoundedHalfUpAndNothingFromZero() {
        assertThat(EveningText.change(1_120, 1_000)).isEqualTo("12% more");
        assertThat(EveningText.change(600, 1_000)).isEqualTo("40% less");
        assertThat(EveningText.change(1_000, 1_000)).isEqualTo("the same");
        assertThat(EveningText.percent(1_005, 1_000)).isEqualTo(1);
        assertThat(EveningText.percent(1_004, 1_000)).isZero();
        assertThat(EveningText.change(500, 0)).isNull();
    }

    @Test
    void theTotalIsTheSumOfEveryShop() {
        Report r = EveningSamples.report();
        ShopDay total = r.total();
        assertThat(total.name()).isEqualTo("All shops");
        assertThat(total.salesMinor()).isEqualTo(1_730_000);
        assertThat(total.cashMinor()).isEqualTo(1_000_000);
        assertThat(total.mobileMoneyMinor()).isEqualTo(580_000);
        assertThat(total.creditMinor()).isEqualTo(150_000);
        assertThat(total.profitMinor()).isEqualTo(406_000);
        assertThat(total.expensesMinor()).isEqualTo(90_000);
        assertThat(total.expenses()).extracting(EveningApi.Expense::amountMinor).containsExactly(60_000L, 30_000L);
        assertThat(total.yesterday().salesMinor()).isEqualTo(1_635_000);
        assertThat(total.lastWeek().salesMinor()).isEqualTo(2_100_000);
    }

    @Test
    void theCaptionNamesTheDayAndEveryShopWithoutDashes() {
        String caption = EveningText.caption(EveningSamples.report());
        assertThat(caption)
                .contains("Demo Hardware")
                .contains("Tuesday 15 December 2026")
                .contains("UGX 1,730,000")
                .contains("Town Shop")
                .contains("Market Shop")
                .doesNotContain("\u2014")
                .doesNotContain("\u2013");
    }

    @Test
    void theCaptionCarriesTheLinkAndSaysWhoItIsForAndForHowLong() {
        String link = "https://shop.example.test/staff/retail/evening-report#link=" + "A".repeat(43);
        String caption = EveningText.caption(EveningSamples.report(), null, link, 7);
        assertThat(caption)
                .endsWith(link)
                .contains("Open this report in BMS, to save it as Excel or PDF (for the owner, works for 7 days):");
        assertThat(EveningText.caption(EveningSamples.report())).doesNotContain("#link=");
    }

    /** Issue #1817: one short line under the sales and the profit, only on a day with sales at a price list. */
    @Test
    void theCaptionSaysWhatWasSoldAtAPriceListOnlyWhenSomethingWas() {
        EveningApi.Report r = EveningSamples.report();
        assertThat(EveningText.caption(r)).doesNotContain("Wholesale");
        EveningApi.Report sold = new EveningApi.Report(
                r.businessDate(),
                r.businessName(),
                r.currency(),
                r.timezone(),
                r.total(),
                r.shops(),
                r.topItems(),
                r.runningOut(),
                r.owing(),
                r.sellers(),
                r.cancels(),
                r.aiLines(),
                r.sentAt(),
                r.sentCopyAt(),
                r.covers(),
                List.of(new EveningApi.SoldAtList("Wholesale", 480_000)));
        assertThat(EveningText.caption(sold).lines().toList().get(2)).isEqualTo("Wholesale sales UGX 480,000.");
        // The copy sent keeps it.
        assertThat(EveningText.caption(sold.withLines(List.of()).sent(null))).contains("Wholesale sales UGX 480,000.");
    }
}
