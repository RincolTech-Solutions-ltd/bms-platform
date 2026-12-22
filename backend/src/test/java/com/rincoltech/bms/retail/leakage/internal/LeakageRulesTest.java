package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.OverLimit;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.SellerFigures;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.ShopSales;
import com.rincoltech.bms.retail.leakage.internal.LeakageRepository.Window2;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Names;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The seller rules without a database (issue #1152, ADR-195, FR-RET-136): a seller with no normal to set against (a new
 * shop with one seller, or a new seller beside sellers who sold little) is left out rather than failing the whole card,
 * and a seller in a shop of one is set against their own 8 weeks. Every figure here is fabricated.
 */
class LeakageRulesTest {

    static final UUID SHOP = UUID.fromString("00000000-0000-0000-0000-00000000a001");
    static final UUID SELLER = UUID.fromString("00000000-0000-0000-0000-00000000b001");
    static final UUID OTHER = UUID.fromString("00000000-0000-0000-0000-00000000b002");

    static final Window2 EMPTY = new Window2(0, 0, 0, 0, 0, 0, 0, 0, 0, 0);

    static final Names CODES = new Names() {
        @Override
        public String shop(UUID branchId) {
            return "Shop 1";
        }

        @Override
        public String seller(UUID userId) {
            return userId.equals(SELLER) ? "Seller A" : "Seller B";
        }
    };

    static Window2 sold(int sales, long salesMinor, long costMinor) {
        return new Window2(sales, salesMinor, costMinor, 20, 0, 0, 0, 0, 0, 0);
    }

    static LeakageRules.Input input(List<SellerFigures> sellers) {
        return new LeakageRules.Input(
                "UGX",
                List.of(new ShopSales(SHOP, 600_000, 0)),
                List.of(),
                List.of(),
                List.of(),
                sellers,
                List.of(),
                List.of(),
                LocalDate.of(2026, 11, 20),
                List.of(),
                List.of(),
                List.of(),
                List.of(),
                List.of(),
                new OverLimit(0, 0),
                List.of(),
                List.of());
    }

    /** Every kind has something to do next: an action, with no figure, dash or word of blame in it (ADR-212). */
    @Test
    void everyKindHasANextStepThatClaimsNothing() {
        for (String kind : List.of(
                "expense_growth",
                "expense_outlier",
                "expense_small_repeats",
                "seller_discounts",
                "seller_late_voids",
                "seller_returns",
                "seller_margin",
                "seller_cash_short",
                "stock_used_rising",
                "stock_damaged_rising",
                "stock_count_short",
                "stock_below_zero",
                "credit_overdue",
                "credit_outpacing_collections",
                "credit_over_limit",
                "price_below_floor_sales",
                "price_not_raised")) {
            assertThat(LeakageRules.nextStep(kind))
                    .as(kind)
                    .startsWith("Next: ")
                    .endsWith(".")
                    .doesNotContainPattern("\\d|[\\u2012-\\u2015]|(?i)steal|theft|fraud|lazy|careless|fault");
        }
        assertThat(LeakageRules.nextStep("something_new")).isEmpty();
    }

    @Test
    void theRulesWordsAreFactsWithNoDash() {
        assertThat(LeakageRules.percent(0.256)).isEqualTo("26%");
        assertThat(LeakageRules.change(-0.12)).isEqualTo("fell 12%");
        assertThat(LeakageRules.change(0.001)).isEqualTo("stayed level");
        assertThat(LeakageRules.times(900_000, 100_000)).isEqualTo("9 times");
        assertThat(LeakageRules.severity(600_000, 10_000_000)).isEqualTo("high");
        assertThat(LeakageRules.severity(150_000, 10_000_000)).isEqualTo("medium");
        assertThat(LeakageRules.severity(30_000, 10_000_000)).isEqualTo("low");
        assertThat(LeakageWeekly.countWords(1)).isEqualTo("1 thing");
        assertThat(LeakageWeekly.countWords(4)).isEqualTo("4 things");
    }

    @Test
    void aNewShopWithOneSellerFindsNothingAndDoesNotFail() {
        SellerFigures only = new SellerFigures(SHOP, SELLER, sold(12, 600_000, 500_000), EMPTY);
        assertThatCode(() -> LeakageRules.findings(input(List.of(only)))).doesNotThrowAnyException();
        assertThat(LeakageRules.findings(input(List.of(only)))).isEmpty();
    }

    @Test
    void aNewSellerBesideSellersWhoSoldLittleFindsNothingAndDoesNotFail() {
        SellerFigures fresh = new SellerFigures(SHOP, SELLER, sold(12, 600_000, 500_000), EMPTY);
        SellerFigures quiet = new SellerFigures(SHOP, OTHER, sold(3, 50_000, 30_000), EMPTY);
        assertThatCode(() -> LeakageRules.findings(input(List.of(fresh, quiet))))
                .doesNotThrowAnyException();
        assertThat(LeakageRules.findings(input(List.of(fresh, quiet))))
                .extracting(Draft::kind)
                .doesNotContain("seller_margin");
    }

    @Test
    void aSellerInAShopOfOneIsSetAgainstTheirOwnWeeksBefore() {
        SellerFigures only = new SellerFigures(SHOP, SELLER, sold(12, 600_000, 500_000), sold(30, 1_000_000, 600_000));
        List<Draft> found = LeakageRules.findings(input(List.of(only)));
        assertThat(found).extracting(Draft::kind).containsExactly("seller_margin");
        assertThat(found.get(0).impactMinor()).isEqualTo(140_000);
        assertThat(found.get(0).words().apply(CODES))
                .isEqualTo("Shop 1: sales by Seller A of UGX 600,000 in the last 4 weeks made a margin of 17%;"
                        + " their own usual was 40%, a difference of UGX 140,000.");
    }

    // Review of ab6b754, must-fix 1: cost above sales is a margin below cost, never a positive margin.
    @Test
    void aSellerWhoseCostWasAboveSalesIsSaidToBeBelowCost() {
        SellerFigures only = new SellerFigures(SHOP, SELLER, sold(12, 600_000, 700_000), sold(30, 1_000_000, 600_000));
        List<Draft> found = LeakageRules.findings(input(List.of(only)));
        assertThat(found).extracting(Draft::kind).containsExactly("seller_margin");
        assertThat(found.get(0).impactMinor()).isEqualTo(340_000);
        assertThat(found.get(0).words().apply(CODES))
                .isEqualTo("Shop 1: sales by Seller A of UGX 600,000 in the last 4 weeks made a margin of 14% below"
                        + " cost; their own usual was 40%, a difference of UGX 340,000.");
    }

    @Test
    void aNormalBelowCostIsSaidToBeBelowCostToo() {
        SellerFigures only =
                new SellerFigures(SHOP, SELLER, sold(12, 600_000, 700_000), sold(30, 1_000_000, 1_050_000));
        List<Draft> found = LeakageRules.findings(input(List.of(only)));
        assertThat(found).extracting(Draft::kind).containsExactly("seller_margin");
        assertThat(found.get(0).impactMinor()).isEqualTo(70_000);
        assertThat(found.get(0).words().apply(CODES))
                .isEqualTo("Shop 1: sales by Seller A of UGX 600,000 in the last 4 weeks made a margin of 14% below"
                        + " cost; their own usual was 5% below cost, a difference of UGX 70,000.");
    }

    @Test
    void aMarginIsWordedWithoutASign() {
        assertThat(LeakageRules.margin(0.35)).isEqualTo("35%");
        // Sold for 100,000 what cost 120,000: 20,000 of the 120,000 is lost, 17% of the cost and not 20%.
        assertThat(LeakageRules.margin((100_000.0 - 120_000) / 100_000)).isEqualTo("17% below cost");
        assertThat(LeakageRules.margin((50_000.0 - 120_000) / 50_000)).isEqualTo("58% below cost");
        assertThat(LeakageRules.margin(0)).isEqualTo("0%");
        assertThat(LeakageRules.margin(-0.004)).isEqualTo("0%");
        assertThat(LeakageRules.margin((1_000_000.0 - 1_006_000) / 1_000_000)).isEqualTo("1% below cost");
        // Never a hundred percent or more, however little it sold for.
        for (long sold = 1; sold < 120_000; sold = sold * 3 + 1) {
            long shown = Math.round((120_000.0 - sold) / 120_000 * 100);
            assertThat(LeakageRules.margin((sold - 120_000.0) / sold))
                    .isEqualTo(shown + "%" + (shown > 0 ? " below cost" : ""));
        }
    }
}
