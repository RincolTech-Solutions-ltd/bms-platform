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
import java.util.Map;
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
        return input(sellers, List.of(), new OverLimit(0, 0));
    }

    static LeakageRules.Input input(
            List<SellerFigures> sellers, List<LeakageRepository.Overdue> overdue, OverLimit overLimit) {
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
                overdue,
                List.of(),
                overLimit,
                List.of(),
                List.of());
    }

    /** Issue #1364, ADR-210: what a few buyers owe is found and shown, and marked so that it is never sent. */
    @Test
    void whatFewerThanFiveBuyersOweIsShownAndNeverSent() {
        for (int buyers : new int[] {1, 4, 5}) {
            List<LeakageRules.Draft> found = LeakageRules.findings(input(
                    List.of(),
                    List.of(new LeakageRepository.Overdue(SHOP, 9, 900_000, 0, buyers)),
                    new OverLimit(buyers, 800_000)));
            assertThat(found)
                    .extracting(LeakageRules.Draft::kind)
                    .containsExactlyInAnyOrder("credit_overdue", "credit_over_limit");
            assertThat(found).allMatch(d -> d.fewBuyers() == (buyers < 5));
        }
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
                .isEqualTo("Shop 1: sales by Seller A of UGX 600,000 in the last 4 weeks made a margin of 17% below"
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
                .isEqualTo("Shop 1: sales by Seller A of UGX 600,000 in the last 4 weeks made a margin of 17% below"
                        + " cost; their own usual was 5% below cost, a difference of UGX 70,000.");
    }

    @Test
    void aMarginIsWordedWithoutASign() {
        assertThat(LeakageRules.margin(0.35)).isEqualTo("35%");
        assertThat(LeakageRules.margin(-0.17)).isEqualTo("17% below cost");
        assertThat(LeakageRules.margin(0)).isEqualTo("0%");
        assertThat(LeakageRules.margin(-0.004)).isEqualTo("0%");
        // Exactly half a percent below cost rounds to 1, and must still say below cost.
        assertThat(LeakageRules.margin(-0.005)).isEqualTo("1% below cost");
        assertThat(LeakageRules.margin((1_000_000.0 - 1_005_000.0) / 1_000_000.0))
                .isEqualTo("1% below cost");
    }

    private static final LocalDate MON = LocalDate.of(2026, 11, 30);

    private static LeakageRepository.BankedDay day(int n, long expected, long banked) {
        return new LeakageRepository.BankedDay(SHOP, MON.plusDays(n), expected, banked, false, 0);
    }

    /** Issue #1382: what is missing of each banked day, after what later days made up. */
    @Test
    void whatIsMissingIsCountedOnceADayAndMadeUpByLaterDays() {
        assertThat(LeakageRules.missing(List.of(day(0, 100_000, 70_000), day(1, 100_000, 100_000))))
                .containsExactly(Map.entry(MON, 30_000L), Map.entry(MON.plusDays(1), 0L));
        // The next day banks its own and the rest.
        assertThat(LeakageRules.missing(List.of(day(0, 100_000, 70_000), day(1, 100_000, 130_000))))
                .containsExactly(Map.entry(MON, 0L), Map.entry(MON.plusDays(1), 0L));
        // A day with nothing banked is made up first, being the oldest, and is no banked day itself.
        assertThat(LeakageRules.missing(List.of(day(0, 50_000, 0), day(1, 100_000, 70_000), day(2, 100_000, 160_000))))
                .containsExactly(Map.entry(MON.plusDays(1), 20_000L), Map.entry(MON.plusDays(2), 0L));
        // Banked ahead of time makes up nothing later: each day is held to its own money.
        assertThat(LeakageRules.missing(List.of(day(0, 100_000, 130_000), day(1, 100_000, 70_000))))
                .containsExactly(Map.entry(MON, 0L), Map.entry(MON.plusDays(1), 30_000L));
        // Within the tolerance, or a little change, is not short; an imported day is never judged.
        assertThat(LeakageRules.missing(List.of(
                        day(0, 100_000, 98_000),
                        new LeakageRepository.BankedDay(SHOP, MON.plusDays(1), 100_000, 95_000, false, 5_000),
                        new LeakageRepository.BankedDay(SHOP, MON.plusDays(2), 100_000, 10_000, true, 0))))
                .containsExactly(Map.entry(MON, 0L), Map.entry(MON.plusDays(1), 0L));
    }
}
