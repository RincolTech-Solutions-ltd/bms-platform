package com.rincoltech.bms.retail.leakage.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Draft;
import com.rincoltech.bms.retail.leakage.internal.LeakageRules.Names;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The AI write-up's guards of Where money is leaking (issue #1152, ADR-195), without a database: what is sent carries codes
 * and figures only, the fixed instructions come first, a line passes only with its own finding's numbers and no dash or
 * word of blame, and codes map back to the real names, Shop 10 never read as Shop 1. Every name here is fabricated.
 */
class LeakageWriterTest {

    static final UUID SHOP = UUID.randomUUID();
    static final UUID SELLER = UUID.randomUUID();

    static Draft draft() {
        return new Draft(
                "seller_discounts",
                LeakageRules.SELLERS,
                180_000,
                SHOP,
                SELLER,
                "/staff/retail/controls",
                n -> n.shop(SHOP) + ": sales by " + n.seller(SELLER) + " had UGX 200,000 off on 10 lines, 7% of"
                        + " their sales.");
    }

    @Test
    void theRequestCarriesCodesAndTheFixedInstructionsFirst() {
        LeakageWriter.Prompt p = LeakageWriter.prompt(List.of(draft()));
        assertThat(p.request().messages().get(0).role()).isEqualTo("system");
        assertThat(p.request().messages().get(0).content()).isEqualTo(LeakageWriter.INSTRUCTIONS);
        assertThat(p.request().messages().get(1).content())
                .contains("1. Shop 1: sales by Seller A had UGX 200,000 off on 10 lines")
                .doesNotContain(SHOP.toString())
                .doesNotContain(SELLER.toString());
        assertThat(p.request().json()).isTrue();
    }

    @Test
    void aLinePassesOnlyWithItsOwnNumbersAndNoBlameOrDash() {
        String finding = "Shop 1: sales by Seller A had UGX 200,000 off on 10 lines, 7% of their sales.";
        assertThat(LeakageWriter.passes("Seller A gave UGX 200,000 off on 10 lines at Shop 1.", finding))
                .isTrue();
        assertThat(LeakageWriter.passes("Seller A gave UGX 250,000 off.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A is lazy with prices.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("Seller A may be stealing.", finding)).isFalse();
        assertThat(LeakageWriter.passes("Seller A " + (char) 0x2014 + " UGX 200,000 off.", finding))
                .isFalse();
        assertThat(LeakageWriter.passes("", finding)).isFalse();
    }

    @Test
    void codesMapBackLongestFirst() {
        LeakageWriter.Codes codes = new LeakageWriter.Codes();
        UUID[] shops = new UUID[10];
        for (int i = 0; i < 10; i++) {
            shops[i] = UUID.randomUUID();
            codes.shop(shops[i]);
        }
        codes.seller(SELLER);
        Map<UUID, String> shopNames = Map.of(shops[0], "Kireka", shops[9], "Ntinda");
        Names real = LeakageService.real(shopNames, Map.of(SELLER, "Test Person"));
        assertThat(codes.back("Shop 10 and Shop 1; Seller A.", real)).isEqualTo("Ntinda and Kireka; Test Person.");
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
}
