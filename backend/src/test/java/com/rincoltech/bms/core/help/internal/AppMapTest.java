package com.rincoltech.bms.core.help.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * The app map as the server reads it (issue #1242, ADR-189, FR-HLP-24): the PWA's {@code src/words/app-map.json} is on the
 * classpath, and the search finds a screen by its name, its search words or a tip on it, best first, only among the screens
 * the person may open (permissions, modules and capabilities), with the screen asked from first. No database.
 */
class AppMapTest {

    static final AppMap MAP = new AppMap(JsonMapper.builder().build());

    static final Set<String> SHOP = Set.of("retail");

    @Test
    void theAppMapOfThePwaIsOnTheClasspath() {
        assertThat(MAP.screens()).hasSizeGreaterThan(40);
        assertThat(MAP.screens())
                .extracting(AppMap.Screen::path)
                .contains("/staff/retail/sale", "/staff/retail/margins");
        assertThat(MAP.vocabulary()).contains("margins", "sell");
    }

    @Test
    void findsAScreenByItsNameOnlyForWhoeverMayOpenIt() {
        List<AppMap.Match> owner =
                MAP.search("where are my margins", null, Set.of("retail.profit.read"), SHOP, Map.of(), 3);
        assertThat(owner).first().extracting(m -> m.screen().path()).isEqualTo("/staff/retail/margins");
        assertThat(MAP.search("where are my margins", null, Set.of("retail.sale.create"), SHOP, Map.of(), 3))
                .extracting(m -> m.screen().path())
                .doesNotContain("/staff/retail/margins");
        // The module must be on too.
        assertThat(MAP.search("where are my margins", null, Set.of("retail.profit.read"), Set.of(), Map.of(), 3))
                .isEmpty();
    }

    /** Issue #1384: Prices and stock opens with a stock read and any one permission that shows selling prices. */
    @Test
    void aScreenAnyOfSeveralPermissionsOpensIsFoundByWhoeverHoldsOne() {
        for (String price : List.of("retail.profit.read", "retail.sale.create", "retail.price.edit")) {
            Set<String> held = Set.of("retail.stock.read", price);
            assertThat(MAP.search("cost price of my items", null, held, SHOP, Map.of(), 3))
                    .extracting(m -> m.screen().path())
                    .contains("/staff/retail/prices-and-stock");
        }
        assertThat(MAP.search("cost price of my items", null, Set.of("retail.stock.read"), SHOP, Map.of(), 3))
                .extracting(m -> m.screen().path())
                .doesNotContain("/staff/retail/prices-and-stock");
    }

    /**
     * Issue #1666 (ADR-247): Stock value opens with the profit, or with buying prices on top of a permission that shows selling
     * prices; buying prices alone open no Stock value, and the pages of profit are never suggested to such a person. Issue #1889: Stock
     * value is the By item view of What my stock is worth, so the page it is found on is that one.
     */
    @Test
    void stockValueIsFoundByAReaderOfBuyingPricesWhoSeesSellingPrices() {
        String asked = "stock value and margins and profit";
        for (String price : List.of("retail.sale.create", "retail.price.edit", "retail.sale.all_sellers")) {
            Set<String> held = Set.of("retail.stock.read", "retail.cost.read", price);
            assertThat(MAP.search(asked, null, held, SHOP, Map.of(), 50))
                    .as(price)
                    .extracting(m -> m.screen().path())
                    .contains("/staff/retail/evaluation")
                    .doesNotContain("/staff/retail/margins", "/staff/retail/profit");
        }
        for (Set<String> less : List.of(
                Set.of("retail.stock.read", "retail.cost.read"),
                Set.of("retail.stock.read", "retail.sale.create"),
                Set.of("retail.cost.read", "retail.sale.create"))) {
            assertThat(MAP.search(asked, null, less, SHOP, Map.of(), 50))
                    .as("%s", less)
                    .extracting(m -> m.screen().path())
                    .doesNotContain("/staff/retail/evaluation");
        }
    }

    /** A word of the question that only starts with a screen's word ("cashier" on "Cash") counts less than a whole one. */
    @Test
    void aWholeWordOfTheNameComesBeforeAWordThatOnlyBeginsWithOne() {
        Set<String> admin = Set.of("core.users.manage", "retail.cashbook.read", "retail.till.close");
        List<AppMap.Match> found = MAP.search("how do i invite a cashier", null, admin, SHOP, Map.of(), 3);
        assertThat(found).first().extracting(m -> m.screen().path()).isEqualTo("/staff/users/new");
        assertThat(found)
                .filteredOn(m -> m.screen().path().equals("/staff/retail/cash-summary"))
                .singleElement()
                .satisfies(
                        m -> assertThat(m.score()).isLessThan(found.getFirst().score()));
    }

    @Test
    void aScreenOfACapabilityNeedsItSwitchedOn() {
        Set<String> buyer = Set.of("retail.purchase.create");
        assertThat(MAP.search("purchase order", null, buyer, SHOP, Map.of(), 3))
                .extracting(m -> m.screen().path())
                .doesNotContain("/staff/retail/purchase-orders");
        assertThat(MAP.search("purchase order", null, buyer, SHOP, Map.of("retail", List.of("purchasing")), 3))
                .extracting(m -> m.screen().path())
                .contains("/staff/retail/purchase-orders");
    }

    @Test
    void theScreenAskedFromComesFirstAndStopWordsFindNothing() {
        Set<String> owner = Set.of("retail.profit.read", "retail.stock.read");
        assertThat(MAP.search("what is this for", null, owner, SHOP, Map.of(), 3))
                .isEmpty();
        assertThat(MAP.search("what is this for", "/staff/retail/evaluation", owner, SHOP, Map.of(), 3))
                .first()
                .extracting(m -> m.screen().path())
                .isEqualTo("/staff/retail/evaluation");
    }
}
