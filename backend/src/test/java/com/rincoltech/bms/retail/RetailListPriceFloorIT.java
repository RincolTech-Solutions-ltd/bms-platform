package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Prices the owner typed in a price list (issue #1787, ADR-020 decision 5 as amended): a list with no minimum profit of its
 * own is held to the cost only, and staff may not sell below the price in it, for that unit and that quantity. Every caller
 * gives the same answer: the sale, the live check, a sale made with no network, a quotation, an order, the check while a price
 * is typed, the mark on a saved one and Where money is leaking. Every name and amount is fabricated.
 */
class RetailListPriceFloorIT extends IntegrationTest {

    /** Sets prices and sees profit; no retail.price.below_cost. */
    static final String OWNER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use,retail.price.override,"
            + "retail.order.manage,retail.document.issue";
    /** The sales role: it may type another price, but sets none. */
    static final String STAFF = RetailTestSupport.SALES + ",retail.pricelist.use,retail.price.override,"
            + "retail.order.manage,retail.document.issue";

    static final String BELOW_COST = STAFF + ",retail.price.below_cost";
    static final String REASON = "Agreed in a test";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID category;
    UUID piece;
    UUID roll;
    UUID wholesale;

    /** General 500, and 300 on the category of every item here; the wholesale list has no set of its own. */
    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-list-floor", false, true);
        api = new RetailTestSupport(http, t);
        capabilities("price_lists", "units", "documents");
        category = api.category("Test Cables");
        piece = api.unit("lf-piece");
        roll = api.unit("lf-roll");
        wholesale = list("Test Wholesale");
        bands(500L, set("Test Cables", 300, List.of(category), List.of()));
    }

    // ---- helpers ---------------------------------------------------------------------------

    static Map<String, Object> body(Object... pairs) {
        Map<String, Object> b = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            if (pairs[i + 1] != null) {
                b.put((String) pairs[i], pairs[i + 1]);
            }
        }
        return b;
    }

    static JsonNode created(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r.getBody();
    }

    static JsonNode ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    /** The words of a refusal for a price that is too low. */
    static String refused(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(r.getBody().get("code").asString()).isEqualTo("price_below_cost");
        return r.getBody().get("detail").asString();
    }

    void put(String path, String perms, Object body) {
        String etag = api.get(path, perms).getHeaders().getETag();
        ok(api.call(HttpMethod.PUT, path, body, perms, "*", etag == null ? Map.of() : Map.of("If-Match", etag)));
    }

    void capabilities(String... keys) {
        Map<String, Object> on = new LinkedHashMap<>();
        for (String key : keys) {
            on.put(key, true);
        }
        put("/settings/capabilities", "core.settings.manage", on);
    }

    static Map<String, Object> set(String name, long profit, List<UUID> categories, List<UUID> lists) {
        return Map.of(
                "name",
                name,
                "bands",
                List.of(Map.of("from_cost_minor", 0, "min_profit_minor", profit)),
                "category_ids",
                categories,
                "price_list_ids",
                lists);
    }

    @SafeVarargs
    final void bands(Long general, Map<String, Object>... sets) {
        put(
                "/settings/profit-bands",
                ADMIN,
                Map.of(
                        "bands",
                        general == null
                                ? List.of()
                                : List.of(Map.of("from_cost_minor", 0, "min_profit_minor", general)),
                        "sets",
                        List.of(sets)));
    }

    UUID list(String name) {
        return RetailTestSupport.id(api.post("/price-lists", Map.of("name", name, "strict", false), OWNER));
    }

    /** An item of the category, bought at {@code cost} and sold at {@code retail}, with stock. */
    UUID item(String name, long cost, long retail) {
        UUID id = RetailTestSupport.id(api.post(
                "/products",
                body(
                        "description",
                        "Test Product " + name,
                        "category_id",
                        category,
                        "unit_id",
                        piece,
                        "cost_minor",
                        cost,
                        "sell_minor",
                        retail),
                ADMIN));
        api.stockUp(t.headOffice(), id, "5000");
        return id;
    }

    /** The same, sold by the roll of {@code size} as well; its own price for the roll, or none. */
    UUID cable(String name, long cost, long retail, String size, Long rollRetail) {
        UUID id = item(name, cost, retail);
        created(api.post(
                "/products/" + id + "/units",
                body("unit_id", roll, "factor", size, "purpose", "both", "sell_minor", rollRetail),
                ADMIN));
        return id;
    }

    void price(UUID list, UUID product, UUID unit, String min, long minor) {
        created(api.post(
                "/price-lists/" + list + "/items",
                body("product_id", product, "unit_id", unit, "min_qty", min, "price_minor", minor),
                OWNER));
    }

    void price(UUID product, long minor) {
        price(wholesale, product, piece, "0", minor);
    }

    static Map<String, Object> line(UUID product, UUID unit, String qty, Long minor) {
        return body(
                "product_id",
                product,
                "unit_id",
                unit,
                "qty",
                qty,
                "unit_price_minor",
                minor,
                "price_override_reason",
                minor == null ? null : REASON);
    }

    Map<String, Object> cash(UUID list, UUID customer, Map<String, Object> line) {
        return body(
                "branch_id",
                t.headOffice(),
                "payment_method",
                "cash",
                "price_list_id",
                list,
                "customer_id",
                customer,
                "lines",
                List.of(line));
    }

    ResponseEntity<JsonNode> post(String path, Map<String, Object> body, String perms) {
        return api.postKeyed(path, body, perms, "*", UUID.randomUUID().toString());
    }

    /** One line sold from the wholesale list; no price typed means the list's own. */
    ResponseEntity<JsonNode> sell(UUID product, UUID unit, String qty, Long minor, String perms) {
        return post("/sales", cash(wholesale, null, line(product, unit, qty, minor)), perms);
    }

    ResponseEntity<JsonNode> sell(UUID product, Long minor, String perms) {
        return sell(product, piece, "1", minor, perms);
    }

    JsonNode live(UUID list, UUID customer, UUID product, UUID unit, String qty, long minor, String perms) {
        return ok(api.post(
                "/sales/price-floor-check",
                body(
                        "branch_id",
                        t.headOffice(),
                        "product_id",
                        product,
                        "unit_id",
                        unit,
                        "qty",
                        qty,
                        "price_minor",
                        minor,
                        "price_list_id",
                        list,
                        "customer_id",
                        customer),
                perms));
    }

    /** The lowest price the live check names for a price of 1, and that this price is itself enough and one less is not. */
    long lowest(UUID list, UUID customer, UUID product, UUID unit, String qty, String rule, String perms) {
        JsonNode said = live(list, customer, product, unit, qty, 1, perms);
        assertThat(said.get("ok").asBoolean()).isFalse();
        assertThat(said.get("rule").asString()).isEqualTo(rule);
        long low = said.get("lowest_price_minor").asLong();
        assertThat(live(list, customer, product, unit, qty, low, perms)
                        .get("ok")
                        .asBoolean())
                .isTrue();
        assertThat(live(list, customer, product, unit, qty, low - 1, perms)
                        .get("ok")
                        .asBoolean())
                .isFalse();
        return low;
    }

    long lowest(UUID product, UUID unit, String qty, String rule, String perms) {
        return lowest(wholesale, null, product, unit, qty, rule, perms);
    }

    /** What the check says while a price of the list is typed, for a caller who may see profit. */
    JsonNode typed(UUID list, UUID product, long minor) {
        return ok(api.post(
                        "/wholesale-prices/check",
                        Map.of(
                                "product_id",
                                product,
                                "price_list_id",
                                list,
                                "prices",
                                List.of(Map.of("price_minor", minor))),
                        OWNER))
                .get("prices")
                .get(0);
    }

    boolean marked(UUID list, UUID product) {
        for (JsonNode i :
                api.get("/price-lists/" + list + "/items", OWNER).getBody().get("items")) {
            if (i.get("product_id").asString().equals(product.toString())) {
                return i.get("below_cost").asBoolean();
            }
        }
        throw new AssertionError("no price of " + product);
    }

    UUID buyer(String name, String field, UUID value) {
        UUID id = RetailTestSupport.id(api.post("/customers", Map.of("name", name), ADMIN));
        String version = null;
        for (JsonNode c : api.get("/customers", ADMIN).getBody().get("items")) {
            if (c.get("id").asString().equals(id.toString())) {
                version = c.get("version").asString();
            }
        }
        ok(api.call(
                HttpMethod.PUT,
                "/customers/" + id + "/pricing",
                Map.of(field, value),
                OWNER,
                "*",
                Map.of("If-Match", String.valueOf(version))));
        return id;
    }

    // ---- the rule --------------------------------------------------------------------------

    @Test
    void theOwnerMaySetAnyPriceFromTheCostUpAndItIsSold() {
        for (long minor : new long[] {5_000, 5_100, 5_299}) {
            UUID item = item("OWN-" + minor, 5_000, 9_000);
            assertThat(typed(wholesale, item, minor).get("ok").asBoolean()).isTrue();
            price(item, minor);
            assertThat(marked(wholesale, item)).isFalse();
            created(sell(item, null, STAFF));
        }
        UUID low = item("OWN-LOW", 5_000, 9_000);
        JsonNode said = typed(wholesale, low, 4_999);
        assertThat(said.get("ok").asBoolean()).isFalse();
        assertThat(said.get("rule").asString()).isEqualTo("at_cost");
        assertThat(said.get("lowest_price_minor").asLong()).isEqualTo(5_000);
        price(low, 4_999);
        assertThat(marked(wholesale, low)).isTrue();
        // The cost rose above the price in the list, or it was set too low: staff are not told the cost.
        assertThat(refused(sell(low, null, STAFF)))
                .isEqualTo("The selling price on line 1 is below the buying price.")
                .doesNotContain("5,000");
        JsonNode staff = live(wholesale, null, low, piece, "1", 4_999, STAFF);
        assertThat(staff.get("ok").asBoolean()).isFalse();
        assertThat(staff.has("lowest_price_minor")).isFalse();
        created(sell(low, null, BELOW_COST));
    }

    @Test
    void staffMayNotSellBelowThePriceInTheListAndAreToldWhatItIs() {
        UUID item = item("STAFF", 5_000, 9_000);
        price(item, 7_000);
        assertThat(refused(sell(item, 6_999L, STAFF)))
                .isEqualTo("The selling price on line 1 is too low. The lowest price allowed is UGX 7,000, the price in"
                        + " Test Wholesale.");
        assertThat(lowest(item, piece, "1", "list_price", STAFF)).isEqualTo(7_000);
        created(sell(item, null, STAFF));
        created(sell(item, 7_500L, STAFF));
    }

    @Test
    void whoSetsPricesMayGoDownToTheCostAndBelowItOnlyWithThePermissionForThat() {
        UUID item = item("PRICER", 5_000, 9_000);
        price(item, 7_000);
        created(sell(item, 5_000L, OWNER));
        assertThat(refused(sell(item, 4_999L, OWNER)))
                .isEqualTo("The selling price on line 1 is too low. The lowest price allowed is UGX 5,000.");
        assertThat(lowest(item, piece, "1", "at_cost", OWNER)).isEqualTo(5_000);
        created(sell(item, 4_000L, BELOW_COST));
    }

    @Test
    void aListWithItsOwnSetWorksAsBeforeForStaffAndOwnerAlike() {
        bands(500L, set("Test Set", 100, List.of(), List.of(wholesale)));
        UUID item = item("OWN-SET", 5_000, 9_000);
        price(item, 7_000);
        for (String perms : List.of(STAFF, OWNER)) {
            created(sell(item, 5_100L, perms));
            refused(sell(item, 5_099L, perms));
            assertThat(live(wholesale, null, item, piece, "1", 5_099, perms)
                            .get("rule")
                            .asString())
                    .isEqualTo("minimum_profit");
        }
        assertThat(typed(wholesale, item, 5_099).get("lowest_price_minor").asLong())
                .isEqualTo(5_100);
        // Taken off the list again, the price in it counts.
        bands(500L);
        refused(sell(item, 6_999L, STAFF));
    }

    /** The decision of 12 Dec 2026 on #1067: an item the list has no price for is sold at its own, by the retail rule. */
    @Test
    void anItemTheListHasNoPriceForKeepsTheRetailRule() {
        UUID item = item("OFF-LIST", 5_000, 9_000);
        created(sell(item, 5_300L, STAFF));
        assertThat(refused(sell(item, 5_299L, STAFF)))
                .isEqualTo("The selling price on line 1 is below the minimum profit set by the owner.");
        assertThat(lowest(item, piece, "1", "minimum_profit", OWNER)).isEqualTo(5_300);
    }

    @Test
    void aBusinessWithNoMinimumProfitKeepsTheRuleOfTheCostOffAList() {
        TestDatabase.owner()
                .sql("DELETE FROM retail_profit_bands WHERE tenant_id = ?")
                .param(t.tenantId())
                .update();
        UUID item = item("NO-BANDS", 5_000, 9_000);
        assertThat(live(null, null, item, piece, "1", 5_000, STAFF).get("ok").asBoolean())
                .isFalse();
        price(item, 5_000);
        assertThat(live(null, null, item, piece, "1", 5_000, STAFF).get("ok").asBoolean())
                .isFalse();
        created(sell(item, null, STAFF));
    }

    // ---- packages, quantity breaks, customers ----------------------------------------------

    @Test
    void aPackageThatFollowsThePieceIsHeldToThePieceTimesItsSize() {
        UUID cable = cable("FOLLOWS", 5_000, 9_000, "100", null);
        price(cable, 5_050);
        created(sell(cable, roll, "1", null, STAFF));
        refused(sell(cable, roll, "1", 504_999L, STAFF));
        assertThat(lowest(cable, roll, "1", "list_price", STAFF)).isEqualTo(505_000);
        assertThat(lowest(cable, roll, "1", "at_cost", OWNER)).isEqualTo(500_000);
        created(sell(cable, roll, "2", 500_000L, OWNER));
    }

    @Test
    void aPackageWithItsOwnPriceIsHeldToThatOne() {
        UUID cable = cable("PACK-OWN", 5_000, 9_000, "100", null);
        price(cable, 5_050);
        price(wholesale, cable, roll, "0", 503_000);
        assertThat(lowest(cable, roll, "1", "list_price", STAFF)).isEqualTo(503_000);
        assertThat(lowest(cable, piece, "1", "list_price", STAFF)).isEqualTo(5_050);
    }

    /** Held at its own lower retail price the package is not priced from the list (issue #1621), so the bands apply. */
    @Test
    void aPackageHeldAtItsLowerRetailPriceKeepsTheRetailRule() {
        UUID cable = cable("PACK-CAPPED", 5_000, 9_000, "100", 540_000L);
        price(cable, 5_500);
        created(sell(cable, roll, "1", null, STAFF));
        assertThat(lowest(cable, roll, "1", "minimum_profit", OWNER)).isEqualTo(530_000);
    }

    /** A piece priced at its cost: a package of an uneven size can round to less than the cost of its pieces. */
    @Test
    void aPackageOfAPieceAtItsCostIsSoldAtWhatFollows() {
        UUID cable = cable("PACK-ROUND", 1_001, 3_000, "1.4", null);
        price(cable, 1_001);
        for (String qty : List.of("1", "3", "7")) {
            created(sell(cable, roll, qty, null, STAFF));
        }
    }

    @Test
    void eachQuantityBreakIsTheLowestPriceFromItsQuantityOn() {
        UUID item = item("BREAKS", 5_000, 9_000);
        price(item, 7_000);
        price(wholesale, item, piece, "10", 6_000);
        assertThat(lowest(item, piece, "9", "list_price", STAFF)).isEqualTo(7_000);
        assertThat(lowest(item, piece, "10", "list_price", STAFF)).isEqualTo(6_000);
        refused(sell(item, piece, "9", 6_000L, STAFF));
        created(sell(item, piece, "10", 6_000L, STAFF));
        // A package counts its pieces against the break of the piece.
        UUID cable = cable("BREAKS-PACK", 5_000, 9_000, "10", null);
        price(cable, 7_000);
        price(wholesale, cable, piece, "20", 6_000);
        assertThat(lowest(cable, roll, "1", "list_price", STAFF)).isEqualTo(70_000);
        assertThat(lowest(cable, roll, "2", "list_price", STAFF)).isEqualTo(60_000);
    }

    @Test
    void theListOfTheCustomerAndOfTheGroupHoldTheirOwnPrices() {
        UUID item = item("BUYERS", 5_000, 9_000);
        UUID mine = list("Test Own List");
        UUID groups = list("Test Group List");
        price(item, 8_000);
        price(mine, item, piece, "0", 6_000);
        price(groups, item, piece, "0", 7_000);
        UUID group = RetailTestSupport.id(
                api.post("/customer-groups", Map.of("name", "Test Group", "price_list_id", groups), OWNER));
        String plain = STAFF.replace(",retail.pricelist.use", "");
        UUID own = buyer("Test Buyer 01", "price_list_id", mine);
        UUID grouped = buyer("Test Buyer 02", "customer_group_id", group);
        Map<UUID, Long> held = Map.of(own, 6_000L, grouped, 7_000L);
        held.forEach((customer, floor) -> {
            UUID list = floor == 6_000 ? mine : groups;
            assertThat(lowest(list, customer, item, piece, "1", "list_price", plain))
                    .isEqualTo(floor);
            refused(post("/sales", cash(null, customer, line(item, piece, "1", floor - 1)), plain));
            created(post("/sales", cash(null, customer, line(item, piece, "1", null)), plain));
        });
    }

    // ---- the other callers -----------------------------------------------------------------

    @Test
    void aQuotationAndAnOrderAreHeldToTheSamePrice() {
        UUID item = item("PAPERS", 5_000, 9_000);
        price(item, 7_000);
        UUID customer = buyer("Test Buyer 01", "price_list_id", wholesale);
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        for (Long minor : new Long[] {6_999L, null}) {
            List<Map<String, Object>> lines = List.of(line(item, piece, "1", minor));
            Map<String, Object> quotation = body(
                    "branch_id",
                    t.headOffice(),
                    "customer_id",
                    customer,
                    "valid_until",
                    today.plusDays(7).toString(),
                    "lines",
                    lines);
            Map<String, Object> order = body(
                    "branch_id",
                    t.headOffice(),
                    "source",
                    "whatsapp",
                    "customer_id",
                    customer,
                    "delivery_place",
                    "Test Place, Plot 1",
                    "delivery_date",
                    today.toString(),
                    "delivery_fee_minor",
                    0,
                    "lines",
                    lines);
            if (minor == null) {
                created(post("/quotations", quotation, STAFF));
                created(post("/orders", order, STAFF));
            } else {
                assertThat(refused(post("/quotations", quotation, STAFF))).contains("UGX 7,000");
                assertThat(refused(post("/orders", order, STAFF))).contains("UGX 7,000");
            }
        }
    }

    ResponseEntity<JsonNode> soldOffline(UUID product, long minor, String perms) {
        // Never before today, when the prices of the list start.
        Instant midnight = LocalDate.now(BusinessClock.DEFAULT_ZONE)
                .atStartOfDay(BusinessClock.DEFAULT_ZONE)
                .toInstant();
        Instant before = Instant.now().minus(Duration.ofMinutes(30));
        Instant at = before.isBefore(midnight) ? midnight : before;
        Map<String, Object> body = cash(
                wholesale, null, body("product_id", product, "unit_id", piece, "qty", "1", "unit_price_minor", minor));
        body.put("client_sale_id", UUID.randomUUID());
        body.put("occurred_at", at.toString());
        body.put("recorded_offline", true);
        body.put("prices_as_of", at.toString());
        return post("/sales", body, perms);
    }

    static List<String> tooLow(ResponseEntity<JsonNode> sale) {
        List<String> words = new ArrayList<>();
        created(sale).get("device").get("clashes").forEach(c -> {
            if (c.get("kind").asString().equals("below_cost")) {
                words.add(c.get("words").asString());
            }
        });
        return words;
    }

    @Test
    void aSaleMadeWithNoNetworkIsMarkedByTheSameRule() {
        UUID item = item("OFFLINE", 5_000, 9_000);
        price(item, 5_100);
        assertThat(tooLow(soldOffline(item, 5_100, STAFF))).isEmpty();
        assertThat(tooLow(soldOffline(item, 5_099, STAFF)))
                .singleElement()
                .asString()
                .contains("below the price in Test Wholesale");
        assertThat(tooLow(soldOffline(item, 5_099, OWNER))).isEmpty();
        assertThat(tooLow(soldOffline(item, 4_999, OWNER))).hasSize(1);
    }

    @Test
    void whereMoneyIsLeakingHoldsWhatWasSoldFromTheListToTheList() {
        UUID listed = item("LEAK-LIST", 5_000, 9_000);
        price(listed, 5_000);
        created(sell(listed, piece, "200", null, STAFF));
        assertThat(belowFloor()).isEmpty();
        // The same item at the same price as a walk-in is 300 short on each of 100.
        created(post("/sales", cash(null, null, line(listed, piece, "100", 5_000L)), BELOW_COST));
        assertThat(belowFloor()).singleElement().asString().contains("1 item was", "UGX 30,000");
        UUID cheap = item("LEAK-CHEAP", 5_000, 9_000);
        price(cheap, 4_000);
        created(sell(cheap, piece, "50", null, BELOW_COST));
        assertThat(belowFloor()).singleElement().asString().contains("2 items were", "UGX 80,000", "UGX 50,000 of it");
    }

    List<String> belowFloor() {
        List<String> sentences = new ArrayList<>();
        ok(api.get("/leakage", "retail.profit.read,retail.stock.read,retail.sale.read,retail.sale.all_sellers"))
                .get("findings")
                .forEach(f -> {
                    if (f.get("kind").asString().equals("price_below_floor_sales")) {
                        sentences.add(f.get("sentence").asString());
                    }
                });
        return sentences;
    }

    /** Prices to check looks at the item's own selling price, which the bands still hold, whatever a list asks. */
    @Test
    void pricesToCheckStillGoesByTheMinimumProfit() {
        UUID item = item("TO-CHECK", 5_000, 5_100);
        price(item, 5_000);
        JsonNode rows = ok(api.get("/prices/to-check", ADMIN)).get("items");
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).get("product_id").asString()).isEqualTo(item.toString());
        assertThat(rows.get(0).get("lowest_price_minor").asLong()).isEqualTo(5_300);
    }
}
