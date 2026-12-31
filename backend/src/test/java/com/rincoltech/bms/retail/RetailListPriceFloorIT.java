package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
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
        pricing(id, Map.of(field, value));
        return id;
    }

    /** The group and the own list of a customer, replaced. */
    void pricing(UUID id, Map<String, Object> to) {
        String version = null;
        for (JsonNode c : api.get("/customers", ADMIN).getBody().get("items")) {
            if (c.get("id").asString().equals(id.toString())) {
                version = c.get("version").asString();
            }
        }
        ok(api.call(
                HttpMethod.PUT,
                "/customers/" + id + "/pricing",
                to,
                OWNER,
                "*",
                Map.of("If-Match", String.valueOf(version))));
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

    /** Before a list held its prices by itself, a set of 0 was the way to sell from it at a small profit (issue #1789). */
    @Test
    void aSetWithNoMinimumProfitLeavesTheListToItsOwnPrices() {
        bands(500L, set("Test Zero", 0, List.of(), List.of(wholesale)));
        UUID item = item("ZERO-SET", 5_000, 9_000);
        price(item, 7_000);
        assertThat(refused(sell(item, 6_999L, STAFF))).contains("UGX 7,000, the price in Test Wholesale");
        assertThat(lowest(item, piece, "1", "list_price", STAFF)).isEqualTo(7_000);
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
        created(sell(item, 5_000L, OWNER));
        assertThat(typed(wholesale, item, 5_000).get("ok").asBoolean()).isTrue();
        assertThat(typed(wholesale, item, 4_999).get("rule").asString()).isEqualTo("at_cost");
        // One amount above 0 is a minimum profit of its own: the set decides, for every cost.
        Map<String, Object> some = new LinkedHashMap<>(set("Test Zero", 0, List.of(), List.of(wholesale)));
        some.put(
                "bands",
                List.of(
                        Map.of("from_cost_minor", 0, "min_profit_minor", 0),
                        Map.of("from_cost_minor", 50_000, "min_profit_minor", 100)));
        bands(500L, some);
        created(sell(item, 5_000L, STAFF));
        refused(sell(item, 4_999L, STAFF));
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
        // After the price was set: one set later does not judge it (issue #1790).
        Instant at = Instant.now();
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

    // ---- a line not priced from the list ----------------------------------------------------

    ResponseEntity<JsonNode> walkIn(UUID product, UUID unit, String qty, Long minor, String perms) {
        return post("/sales", cash(null, null, line(product, unit, qty, minor)), perms);
    }

    @Test
    void leavingTheListOffTheSaleDoesNotGoRoundIt() {
        UUID item = item("ROUND", 5_000, 9_000);
        price(item, 7_000);
        assertThat(refused(walkIn(item, piece, "1", 6_999L, STAFF)))
                .isEqualTo("The selling price on line 1 is too low. The lowest price allowed is UGX 7,000.");
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
        created(walkIn(item, piece, "1", 7_000L, STAFF));
        // Whoever sets prices has the retail rule there, as before, and retail.price.below_cost none.
        created(walkIn(item, piece, "1", 5_300L, OWNER));
        refused(walkIn(item, piece, "1", 5_299L, OWNER));
        created(walkIn(item, piece, "1", 4_000L, BELOW_COST));
    }

    @Test
    void aSellerWhoMayNotSeeTheListsIsNotToldThePrice() {
        String plain = STAFF.replace(",retail.pricelist.use", "") + ",retail.profit.read";
        UUID item = item("UNSEEN", 5_000, 9_000);
        price(item, 7_000);
        assertThat(refused(walkIn(item, piece, "1", 6_999L, plain)))
                .isEqualTo("The selling price on line 1 is below the lowest price the owner allows.");
        JsonNode said = live(null, null, item, piece, "1", 6_999, plain);
        assertThat(said.get("rule").asString()).isEqualTo("owner_price");
        assertThat(said.has("lowest_price_minor")).isFalse();
    }

    @Test
    void theItemsOwnPriceAlwaysSellsAlsoUnderTheWholesalePrice() {
        UUID item = item("UNDER", 5_000, 6_000);
        price(item, 7_000);
        String plain = STAFF.replace(",retail.pricelist.use", "");
        created(walkIn(item, piece, "1", null, plain));
        created(walkIn(item, piece, "1", 6_500L, plain));
        // Its own price is no secret, so it is named.
        assertThat(refused(walkIn(item, piece, "1", 5_999L, plain))).contains("The lowest price allowed is UGX 6,000.");
    }

    @Test
    void theMinimumProfitStaysTheLimitWhereItIsHigher() {
        UUID item = item("HIGHER", 5_000, 9_000);
        price(item, 5_100);
        assertThat(refused(walkIn(item, piece, "1", 5_299L, STAFF)))
                .isEqualTo("The selling price on line 1 is below the minimum profit set by the owner.");
        created(walkIn(item, piece, "1", 5_300L, STAFF));
    }

    @Test
    void packagesAndQuantityBreaksCountOffTheListToo() {
        UUID item = item("ROUND-BREAK", 5_000, 9_000);
        price(item, 7_000);
        price(wholesale, item, piece, "10", 6_000);
        assertThat(lowest(null, null, item, piece, "9", "owner_price", STAFF)).isEqualTo(7_000);
        assertThat(lowest(null, null, item, piece, "10", "owner_price", STAFF)).isEqualTo(6_000);
        UUID follows = cable("ROUND-FOLLOWS", 5_000, 9_000, "100", null);
        price(follows, 7_000);
        assertThat(lowest(null, null, follows, roll, "1", "owner_price", STAFF)).isEqualTo(700_000);
        UUID own = cable("ROUND-OWN", 5_000, 9_000, "100", null);
        price(wholesale, own, roll, "0", 650_000);
        assertThat(lowest(null, null, own, roll, "1", "owner_price", STAFF)).isEqualTo(650_000);
        // Its own retail price for the roll is lower than what follows from the piece.
        UUID capped = cable("ROUND-CAPPED", 5_000, 9_000, "100", 600_000L);
        price(capped, 7_000);
        assertThat(lowest(null, null, capped, roll, "1", "owner_price", STAFF)).isEqualTo(600_000);
        assertThat(lowest(wholesale, null, capped, roll, "1", "owner_price", STAFF))
                .isEqualTo(600_000);
    }

    /** Another unit, or fewer than the break asks, is no way round the prices of the list, with the list chosen or not. */
    @Test
    void anotherUnitOrASmallerQuantityDoesNotGoRoundTheList() {
        UUID rolls = cable("OTHER-UNIT", 5_000, 9_000, "100", null);
        price(wholesale, rolls, roll, "0", 650_000);
        price(wholesale, rolls, roll, "10", 600_050);
        UUID many = item("OTHER-QTY", 5_000, 9_000);
        price(wholesale, many, piece, "10", 6_000);
        UUID manyPieces = cable("OTHER-BREAK", 5_000, 9_000, "100", null);
        price(wholesale, manyPieces, piece, "500", 6_000);
        for (UUID list : new UUID[] {wholesale, null}) {
            assertThat(lowest(list, null, rolls, piece, "100", "owner_price", STAFF))
                    .isEqualTo(6_500);
            // As many pieces as ten rolls: the price of ten, its share rounded down.
            assertThat(lowest(list, null, rolls, piece, "1000", "owner_price", STAFF))
                    .isEqualTo(6_000);
            assertThat(lowest(list, null, many, piece, "9", "owner_price", STAFF))
                    .isEqualTo(6_000);
            assertThat(lowest(list, null, manyPieces, roll, "1", "owner_price", STAFF))
                    .isEqualTo(600_000);
            refused(post("/sales", cash(list, null, line(rolls, piece, "100", 5_300L)), STAFF));
            created(post("/sales", cash(list, null, line(rolls, piece, "1", null)), STAFF));
            Map<String, Object> two = cash(list, null, line(many, piece, "5", 5_300L));
            two.put("lines", List.of(line(many, piece, "5", 5_300L), line(many, piece, "5", 5_300L)));
            refused(post("/sales", two, STAFF));
            two.put("lines", List.of(line(many, piece, "5", 6_000L), line(many, piece, "5", null)));
            JsonNode sale = created(post("/sales", two, STAFF));
            // The item's own price stays good at another quantity, on a list that has none for it.
            created(post(
                    "/sales/" + sale.get("id").asString() + "/edit",
                    body("reason", REASON, "lines", List.of(Map.of("line_no", 2, "qty", "4"))),
                    EDITOR));
        }
    }

    @Test
    void onlyListsForEverybodyLowerTheLimit() {
        UUID item = item("WHICH", 5_000, 9_000);
        price(item, 7_000);
        UUID one = list("Test One Buyer");
        UUID some = list("Test Some Buyers");
        buyer("Test Buyer 01", "price_list_id", one);
        api.post("/customer-groups", Map.of("name", "Test Group", "price_list_id", some), OWNER);
        price(one, item, piece, "0", 5_500);
        price(some, item, piece, "0", 6_000);
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
        // A second list for everybody: the lowest counts.
        UUID other = list("Test Other");
        price(other, item, piece, "0", 6_500);
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(6_500);
        // One with a set of its own is judged by that set, and says nothing about other sales.
        bands(500L, set("Test Set", 100, List.of(), List.of(other)));
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
    }

    @Test
    void aListOnlyOneCustomerOrGroupHasCountsWhenThereIsNoOther() {
        UUID item = item("ONLY-ONE", 5_000, 9_000);
        UUID one = list("Test One Buyer");
        buyer("Test Buyer 01", "price_list_id", one);
        price(one, item, piece, "0", 6_000);
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(6_000);
    }

    @Test
    void theListNamedWholesaleIsForEverybodyAlsoWhenACustomerHasIt() {
        UUID named = list("Wholesale");
        UUID one = list("Test One Buyer");
        buyer("Test Buyer 01", "price_list_id", named);
        buyer("Test Buyer 02", "price_list_id", one);
        UUID item = item("NAMED", 5_000, 9_000);
        price(named, item, piece, "0", 7_000);
        price(one, item, piece, "0", 6_000);
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
    }

    UUID group(String name, UUID list) {
        return RetailTestSupport.id(api.post("/customer-groups", Map.of("name", name, "price_list_id", list), OWNER));
    }

    /** The list a whole group buys at goes before the one of a single customer (issue #1789). */
    @Test
    void theListOfAGroupGoesBeforeTheOneOfACustomer() {
        UUID main = list("Test Main");
        UUID special = list("Test One Buyer");
        group("Test Shops", main);
        buyer("Test Buyer 01", "price_list_id", special);
        UUID item = item("TIERS", 5_000, 9_000);
        price(main, item, piece, "0", 7_000);
        price(special, item, piece, "0", 5_500);
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
        // An item only the customer's list prices is held to that one still.
        UUID only = item("TIERS-ONLY", 5_000, 9_000);
        price(special, only, piece, "0", 5_500);
        assertThat(lowest(null, null, only, piece, "1", "owner_price", STAFF)).isEqualTo(5_500);
    }

    @Test
    void aSpecialListStaysSpecialWhenItsGroupIsSwitchedOff() {
        UUID special = list("Test Some Buyers");
        UUID group = group("Test Group", special);
        UUID item = item("GROUP-OFF", 5_000, 9_000);
        price(item, 7_000);
        price(special, item, piece, "0", 5_500);
        ok(api.call(
                HttpMethod.PUT,
                "/customer-groups/" + group,
                Map.of("name", "Test Group", "price_list_id", special, "active", false),
                OWNER,
                "*",
                Map.of("If-Match", "1")));
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
    }

    @Test
    void aSpecialListStaysSpecialWhenItsLastCustomerIsMovedOff() {
        UUID special = list("Test One Buyer");
        UUID buyer = buyer("Test Buyer 01", "price_list_id", special);
        UUID item = item("MOVED-OFF", 5_000, 9_000);
        price(item, 7_000);
        price(special, item, piece, "0", 5_500);
        pricing(buyer, Map.of());
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
        // The same for a group whose list is taken off.
        UUID some = list("Test Some Buyers");
        UUID group = group("Test Group", some);
        price(some, item, piece, "0", 6_000);
        ok(api.call(
                HttpMethod.PUT,
                "/customer-groups/" + group,
                Map.of("name", "Test Group", "active", true),
                OWNER,
                "*",
                Map.of("If-Match", "1")));
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
    }

    /** An item that no list for everybody prices: a main list at 7,000 and a special one at 5,500. */
    UUID mainAndSpecial(UUID main, UUID special) {
        UUID item = item("STEPS", 5_000, 9_000);
        price(main, item, piece, "0", 7_000);
        price(special, item, piece, "0", 5_500);
        return item;
    }

    /** A list that nobody has any more goes before one that somebody has, whoever that is (review of #1805). */
    @Test
    void aMainListACustomerOnceHadGoesBeforeTheOneOfAGroup() {
        UUID main = list("Test Main");
        pricing(buyer("Test Buyer 01", "price_list_id", main), Map.of());
        UUID special = list("Test Some Buyers");
        group("Test Group", special);
        assertThat(lowest(null, null, mainAndSpecial(main, special), piece, "1", "owner_price", STAFF))
                .isEqualTo(7_000);
    }

    @Test
    void aMainListOfAGroupThatIsSwitchedOffGoesBeforeTheOneOfACustomer() {
        UUID main = list("Test Main");
        UUID group = group("Test Shops", main);
        ok(api.call(
                HttpMethod.PUT,
                "/customer-groups/" + group,
                Map.of("name", "Test Shops", "price_list_id", main, "active", false),
                OWNER,
                "*",
                Map.of("If-Match", "1")));
        UUID special = list("Test One Buyer");
        buyer("Test Buyer 01", "price_list_id", special);
        assertThat(lowest(null, null, mainAndSpecial(main, special), piece, "1", "owner_price", STAFF))
                .isEqualTo(7_000);
    }

    @Test
    void aMainListWhoseLastCustomerWasMovedOffGoesBeforeTheOneOfACustomer() {
        UUID main = list("Test Main");
        UUID special = list("Test One Buyer");
        UUID first = buyer("Test Buyer 01", "price_list_id", main);
        buyer("Test Buyer 02", "price_list_id", special);
        pricing(first, Map.of());
        assertThat(lowest(null, null, mainAndSpecial(main, special), piece, "1", "owner_price", STAFF))
                .isEqualTo(7_000);
    }

    void switchOff(UUID list) {
        String path = "/price-lists/" + list;
        ok(api.call(
                HttpMethod.PATCH,
                path,
                Map.of("active", false),
                OWNER,
                "*",
                Map.of("If-Match", api.get(path, OWNER).getHeaders().getETag())));
    }

    @Test
    void aListOrPriceListsSwitchedOffHoldNothing() {
        UUID item = item("OFF", 5_000, 9_000);
        price(item, 7_000);
        UUID other = list("Test Other");
        price(other, item, piece, "0", 8_000);
        switchOff(wholesale);
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(8_000);
        put("/settings/capabilities", "core.settings.manage", Map.of("units", true, "price_lists", false));
        created(walkIn(item, piece, "1", 5_300L, STAFF));
        assertThat(refused(walkIn(item, piece, "1", 5_299L, STAFF))).contains("minimum profit");
    }

    /** A price that applied only from two days ago to yesterday. */
    void ended(UUID product, long minor, LocalDate today) {
        TestDatabase.owner()
                .sql("INSERT INTO retail_price_list_items (id, tenant_id, price_list_id, product_id, unit_id, min_qty,"
                        + " price_minor, valid_from, valid_to) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)")
                .params(
                        UUID.randomUUID(),
                        t.tenantId(),
                        wholesale,
                        product,
                        piece,
                        minor,
                        java.sql.Date.valueOf(today.minusDays(2)),
                        java.sql.Date.valueOf(today.minusDays(1)))
                .update();
    }

    @Test
    void aPriceCountsOnItsOwnDaysOnly() {
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        UUID item = item("DAYS", 5_000, 9_000);
        ended(item, 7_000, today);
        // Over: the retail rule, from the list or not.
        assertThat(live(wholesale, null, item, piece, "1", 5_300, STAFF)
                        .get("ok")
                        .asBoolean())
                .isTrue();
        assertThat(live(null, null, item, piece, "1", 5_300, STAFF).get("ok").asBoolean())
                .isTrue();
        for (UUID list : new UUID[] {wholesale, null}) {
            JsonNode then = ok(api.post(
                    "/sales/price-floor-check",
                    body(
                            "branch_id",
                            t.headOffice(),
                            "product_id",
                            item,
                            "qty",
                            "1",
                            "price_minor",
                            6_999,
                            "price_list_id",
                            list,
                            "sale_date",
                            today.minusDays(1).toString()),
                    STAFF));
            assertThat(then.get("ok").asBoolean()).isFalse();
            assertThat(then.get("lowest_price_minor").asLong()).isEqualTo(7_000);
        }
    }

    /** Whoever may not set prices cannot date a sale before a rise to sell at the lower price of then (issue #1789). */
    @Test
    void anEarlierDateIsNoWayToAnOlderPrice() {
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        UUID item = item("BACKDATED", 5_000, 9_000);
        ended(item, 6_000, today);
        price(item, 7_000);
        for (UUID list : new UUID[] {wholesale, null}) {
            for (Long minor : new Long[] {6_000L, 6_999L}) {
                assertThat(refused(dated(item, list, minor, today.minusDays(1), STAFF)))
                        .contains("UGX 7,000");
            }
            created(dated(item, list, 7_000L, today.minusDays(1), STAFF));
            created(dated(item, list, 6_000L, today.minusDays(1), OWNER));
        }
        // The price of the list itself on that day, with none typed.
        refused(dated(item, wholesale, null, today.minusDays(1), STAFF));
        // Correcting a sale of that day goes by its own prices, in the form and at the save.
        JsonNode old = created(dated(item, wholesale, null, today.minusDays(1), OWNER));
        created(edit(old, Map.of("qty", "3", "unit_price_minor", 6_100), null, EDITOR));
        refused(edit(
                created(dated(item, wholesale, null, today.minusDays(1), OWNER)),
                Map.of("unit_price_minor", 5_999),
                null,
                EDITOR));
        // One item with the same price on both days sells on either.
        UUID same = item("BACKDATED-SAME", 5_000, 9_000);
        ended(same, 6_000, today);
        price(same, 6_000);
        created(dated(same, wholesale, null, today.minusDays(1), STAFF));
    }

    ResponseEntity<JsonNode> dated(UUID product, UUID list, Long minor, LocalDate day, String perms) {
        Map<String, Object> sale = cash(list, null, line(product, piece, "1", minor));
        sale.put("sale_date", day.toString());
        return post("/sales", sale, perms);
    }

    @Test
    void aQuotationAnOrderAndAnOfflineSaleOffTheListAreHeldTooAndTheOfflineOneIsCounted() {
        UUID item = item("ROUND-PAPERS", 5_000, 9_000);
        price(item, 7_000);
        UUID customer = RetailTestSupport.id(api.post("/customers", Map.of("name", "Test Buyer 01"), ADMIN));
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        List<Map<String, Object>> lines = List.of(line(item, piece, "1", 6_999L));
        assertThat(refused(post(
                        "/quotations",
                        body(
                                "branch_id",
                                t.headOffice(),
                                "customer_id",
                                customer,
                                "valid_until",
                                today.plusDays(7).toString(),
                                "lines",
                                lines),
                        STAFF)))
                .contains("UGX 7,000");
        assertThat(refused(post(
                        "/orders",
                        body(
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
                                lines),
                        STAFF)))
                .contains("UGX 7,000");
        // Sold at the item's own price it brings in more, which does not make good the one sold for less.
        created(walkIn(item, piece, "100", null, STAFF));
        assertThat(belowFloor()).isEmpty();
        String at = Instant.now().toString();
        for (UUID list : new UUID[] {null, wholesale}) {
            Map<String, Object> sale = cash(
                    list, null, body("product_id", item, "unit_id", piece, "qty", "20", "unit_price_minor", 6_000));
            sale.put("client_sale_id", UUID.randomUUID());
            sale.put("occurred_at", at);
            sale.put("recorded_offline", true);
            sale.put("prices_as_of", at);
            assertThat(tooLow(post("/sales", sale, STAFF)))
                    .singleElement()
                    .asString()
                    .contains(list == null ? "below the lowest price the owner allows" : "below the price in");
        }
        assertThat(belowFloor())
                .singleElement()
                .asString()
                .contains("1 item was", "UGX 40,000")
                .doesNotContain("of it below cost");
    }

    // ---- editing a sale ---------------------------------------------------------------------

    static final String EDITOR = STAFF + ",retail.sale.void";

    ResponseEntity<JsonNode> edit(JsonNode sale, Map<String, Object> change, String method, String perms) {
        Map<String, Object> l = new LinkedHashMap<>(change);
        l.put("line_no", 1);
        return post(
                "/sales/" + sale.get("id").asString() + "/edit",
                body("reason", REASON, "payment_method", method, "lines", List.of(l)),
                perms);
    }

    JsonNode kept(UUID product, String qty, long minor, String perms) {
        return ok(api.post(
                "/sales/price-floor-check",
                body(
                        "branch_id",
                        t.headOffice(),
                        "product_id",
                        product,
                        "qty",
                        qty,
                        "price_minor",
                        minor,
                        "price_list_id",
                        wholesale,
                        "kept_price",
                        true),
                perms));
    }

    @Test
    void anEditCannotKeepTheBreakOfALargerQuantity() {
        UUID item = item("EDIT-BREAK", 5_000, 9_000);
        price(item, 7_000);
        price(wholesale, item, piece, "10", 6_000);
        JsonNode sale = created(sell(item, piece, "10", null, STAFF));
        assertThat(refused(edit(sale, Map.of("qty", "1"), null, EDITOR))).contains("UGX 7,000");
        assertThat(kept(item, "1", 6_000, EDITOR).get("ok").asBoolean()).isFalse();
        // Still at the break, and at the price for one.
        JsonNode fewer = created(edit(sale, Map.of("qty", "12"), null, EDITOR));
        created(edit(fewer, Map.of("qty", "1", "unit_price_minor", 7_000), null, EDITOR));
    }

    @Test
    void howASaleWasPaidIsCorrectedWhateverItsPrice() {
        UUID item = item("EDIT-PAID", 5_000, 9_000);
        price(item, 7_000);
        JsonNode sale = created(sell(item, 6_000L, OWNER));
        JsonNode paid = created(edit(sale, Map.of(), "bank", EDITOR));
        assertThat(paid.get("total_minor").asLong()).isEqualTo(6_000);
        // The same price for another quantity is a new decision, which is not theirs.
        refused(edit(paid, Map.of("qty", "2"), null, EDITOR));
        created(edit(paid, Map.of("qty", "2"), null, OWNER + ",retail.sale.void"));
    }

    @Test
    void aPriceRaisedTheSameDayDoesNotStopACorrection() {
        UUID item = item("EDIT-RAISED", 5_000, 9_000);
        price(item, 6_000);
        JsonNode sale = created(sell(item, piece, "3", null, STAFF));
        JsonNode typed = created(walkIn(item, piece, "3", 6_000L, STAFF));
        ok(api.call(
                HttpMethod.PUT,
                "/products/" + item + "/wholesale-prices",
                Map.of("wholesale_list_id", wholesale, "wholesale_prices", List.of(Map.of("price_minor", 7_000))),
                OWNER,
                "*",
                Map.of("Idempotency-Key", UUID.randomUUID().toString())));
        refused(sell(item, 6_000L, STAFF));
        refused(walkIn(item, piece, "3", 6_000L, STAFF));
        created(edit(typed, Map.of("qty", "2"), null, EDITOR));
        assertThat(kept(item, "2", 6_000, EDITOR).get("ok").asBoolean()).isTrue();
        assertThat(kept(item, "2", 5_999, EDITOR).get("ok").asBoolean()).isFalse();
        JsonNode paid = created(edit(sale, Map.of(), "bank", EDITOR));
        created(edit(paid, Map.of("qty", "2"), null, EDITOR));
    }

    @Test
    void anEditOffTheListIsHeldToTheListToo() {
        UUID item = item("EDIT-ROUND", 5_000, 9_000);
        price(item, 7_000);
        JsonNode sale = created(walkIn(item, piece, "2", null, STAFF));
        refused(edit(sale, Map.of("unit_price_minor", 6_999), null, EDITOR));
        created(edit(sale, Map.of("qty", "3"), null, EDITOR));
    }

    // ---- a price that is kept, and the day of a late sale (issue #1790) -----------------------

    /** Buys more at {@code cost}, which moves the average buying price of the shop. */
    void bought(UUID product, String qty, long cost) {
        created(post(
                "/purchases",
                body(
                        "purchased_on",
                        LocalDate.now(BusinessClock.DEFAULT_ZONE).toString(),
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(body(
                                "product_id",
                                product,
                                "cost_minor",
                                cost,
                                "qty_by_branch",
                                List.of(Map.of("branch_id", t.headOffice(), "qty", qty))))),
                ADMIN));
    }

    /** The live check of Edit this sale for line 1 of the sale at another quantity. */
    boolean keptOk(JsonNode sale, UUID unit, String qty, long minor, String perms) {
        return keptSaid(sale, unit, qty, minor, perms).get("ok").asBoolean();
    }

    JsonNode keptSaid(JsonNode sale, UUID unit, String qty, long minor, String perms) {
        return ok(api.post(
                "/sales/price-floor-check",
                body(
                        "branch_id",
                        t.headOffice(),
                        "product_id",
                        sale.get("lines").get(0).get("product_id").asString(),
                        "unit_id",
                        unit,
                        "qty",
                        qty,
                        "price_minor",
                        minor,
                        "price_list_id",
                        sale.path("price_list_id").asString(null),
                        "kept_price",
                        true,
                        "sale_id",
                        sale.get("id").asString(),
                        "line_no",
                        1),
                perms));
    }

    @Test
    void aKeptPriceIsJudgedByTheBuyingPriceSavedOnTheLine() {
        UUID item = item("KEPT", 5_000, 9_000);
        JsonNode sale = created(walkIn(item, piece, "3", 5_300L, STAFF));
        bought(item, "5000", 8_000);
        refused(walkIn(item, piece, "3", 5_300L, STAFF));
        JsonNode more = created(edit(sale, Map.of("qty", "30"), null, EDITOR));
        assertThat(keptOk(sale, null, "30", 5_300, EDITOR)).isTrue();
        // Another price, or someone who may not correct the sale, is answered by today's.
        assertThat(keptOk(sale, null, "30", 5_301, EDITOR)).isFalse();
        assertThat(keptOk(sale, null, "30", 5_300, STAFF)).isFalse();
        // Corrected once more: the price is still the one given at the first buying price.
        assertThat(keptOk(more, null, "2", 5_300, EDITOR)).isTrue();
        JsonNode fewer = created(edit(more, Map.of("qty", "2"), null, EDITOR));
        // A price typed anew is judged by today's, up and down.
        refused(edit(fewer, Map.of("unit_price_minor", 5_400), null, EDITOR));
        refused(edit(fewer, Map.of("qty", "3", "unit_price_minor", 5_200), null, EDITOR));
        JsonNode anew = created(edit(fewer, Map.of("unit_price_minor", 7_000), null, EDITOR));
        bought(item, "10000", 8_000);
        created(edit(anew, Map.of("qty", "4"), null, EDITOR));
        refused(edit(
                created(walkIn(item, piece, "1", 7_600L, STAFF)), Map.of("unit_price_minor", 7_000), null, EDITOR));
    }

    @Test
    void aKeptPriceOfAPackageIsJudgedByTheSavedBuyingPriceOfItsPieces() {
        UUID cable = cable("KEPT-PACK", 5_000, 9_000, "100", null);
        JsonNode sale = created(walkIn(cable, roll, "2", 530_000L, STAFF));
        bought(cable, "5000", 8_000);
        refused(walkIn(cable, roll, "3", 530_000L, STAFF));
        created(edit(sale, Map.of("qty", "3"), null, EDITOR));
        assertThat(keptOk(sale, roll, "3", 530_000, EDITOR)).isTrue();
        // The same figure for a piece is not the price of this line.
        assertThat(keptOk(sale, null, "3", 5_300, EDITOR)).isFalse();
    }

    @Test
    void theOwnersListLimitStaysForAKeptPrice() {
        UUID item = item("KEPT-LIST", 5_000, 9_000);
        price(item, 6_700);
        JsonNode sale = created(sell(item, piece, "3", 5_500L, OWNER));
        bought(item, "5000", 8_000);
        // The price in the list is still above the buying price of then, so it is the least for staff.
        assertThat(refused(edit(sale, Map.of("qty", "30"), null, EDITOR))).contains("UGX 6,700");
        assertThat(keptOk(sale, null, "30", 5_500, EDITOR)).isFalse();
        // Whoever sets prices is held to the buying price, the one of then: 5,500 is under today's.
        created(edit(sale, Map.of("qty", "30"), null, OWNER + ",retail.sale.void"));
    }

    @Test
    void aLineWithoutASavedBuyingPriceIsJudgedByTodays() {
        UUID item = item("KEPT-NONE", 5_000, 9_000);
        // Stock whose buying price nobody knew, as old records brought it in; the item page has asked for one since.
        TestDatabase.owner()
                .sql("UPDATE retail_stock_balances SET avg_cost_minor = 0 WHERE tenant_id = ? AND product_id = ?")
                .params(t.tenantId(), item)
                .update();
        JsonNode sale = created(walkIn(item, piece, "3", 400L, STAFF));
        assertThat(keptOk(sale, null, "4", 400, EDITOR)).isTrue();
        bought(item, "5000", 8_000);
        assertThat(keptOk(sale, null, "4", 400, EDITOR)).isFalse();
        refused(edit(sale, Map.of("qty", "4"), null, EDITOR));
        created(edit(sale, Map.of(), "bank", EDITOR));
    }

    @Test
    void aKeptPriceIsJudgedByTodaysBuyingPriceWhereThatIsLower() {
        UUID item = item("KEPT-FELL", 5_000, 9_000);
        JsonNode sale = created(walkIn(item, piece, "3", 4_500L, BELOW_COST));
        JsonNode low = created(walkIn(item, piece, "3", 3_200L, BELOW_COST));
        assertThat(keptOk(sale, null, "4", 4_500, EDITOR)).isFalse();
        refused(edit(sale, Map.of("qty", "4"), null, EDITOR));
        // The average falls to 3,000, so 3,300 is enough today, kept or typed anew.
        bought(item, "5000", 1_000);
        assertThat(keptOk(sale, null, "4", 4_500, EDITOR)).isTrue();
        created(edit(sale, Map.of("qty", "4"), null, EDITOR));
        assertThat(keptOk(low, null, "4", 3_200, EDITOR)).isFalse();
        refused(edit(low, Map.of("qty", "4"), null, EDITOR));
    }

    /** Bands whose minimum profit falls as the buying price rises: the lower buying price asks for the higher price (issue #1804). */
    @Test
    void aKeptPriceIsEnoughWhenEitherBuyingPriceAllowsIt() {
        Map<String, Object> falling = new LinkedHashMap<>(set("Test Cables", 0, List.of(category), List.of()));
        falling.put(
                "bands",
                List.of(
                        Map.of("from_cost_minor", 0, "min_profit_minor", 3_000),
                        Map.of("from_cost_minor", 4_000, "min_profit_minor", 100)));
        bands(500L, falling);
        UUID fell = item("KEPT-EITHER", 5_000, 9_000);
        JsonNode sale = created(walkIn(fell, piece, "3", 5_200L, STAFF));
        JsonNode low = created(walkIn(fell, piece, "3", 5_050L, BELOW_COST));
        // The average is 3,000 now, which asks for 6,000; the one of the sale asks for 5,100.
        bought(fell, "4994", 999);
        refused(walkIn(fell, piece, "3", 5_200L, STAFF));
        assertThat(keptOk(sale, null, "4", 5_200, EDITOR)).isTrue();
        created(edit(sale, Map.of("qty", "4"), null, EDITOR));
        // Refused by both, it names the lower of the two.
        String owner = OWNER + ",retail.sale.void";
        assertThat(keptSaid(low, null, "4", 5_050, owner)
                        .get("lowest_price_minor")
                        .asLong())
                .isEqualTo(5_100);
        assertThat(refused(edit(low, Map.of("qty", "4"), null, owner))).contains("UGX 5,100");
        // The other way: sold at a low buying price, and today's asks for less.
        UUID rose = item("KEPT-EITHER-UP", 3_000, 9_000);
        JsonNode cheap = created(walkIn(rose, piece, "3", 5_500L, BELOW_COST));
        bought(rose, "4997", 7_000);
        assertThat(keptOk(cheap, null, "4", 5_500, EDITOR)).isTrue();
        created(edit(cheap, Map.of("qty", "4"), null, EDITOR));
    }

    /** The buying price is saved for a piece, and a correction sells the package at the size it has now. */
    @Test
    void aKeptPriceOfAPackageResizedSinceIsHeldToItsPiecesOfNow() {
        UUID cable = cable("KEPT-SIZE", 5_000, 9_000, "100", null);
        JsonNode sale = created(walkIn(cable, roll, "2", 530_000L, STAFF));
        bought(cable, "5000", 8_000);
        roll(cable, Map.of("factor", "101"));
        assertThat(keptOk(sale, roll, "3", 530_000, EDITOR)).isFalse();
        refused(edit(sale, Map.of("qty", "3"), null, EDITOR));
        roll(cable, Map.of("factor", "90"));
        assertThat(keptOk(sale, roll, "3", 530_000, EDITOR)).isTrue();
        created(edit(sale, Map.of("qty", "3"), null, EDITOR));
    }

    /** A sale made with no network at that moment, whose phone had saved its prices then. */
    ResponseEntity<JsonNode> late(UUID list, UUID product, UUID unit, long minor, Instant at) {
        return late(list, product, unit, "1", minor, at);
    }

    ResponseEntity<JsonNode> late(UUID list, UUID product, UUID unit, String qty, long minor, Instant at) {
        Map<String, Object> sale =
                cash(list, null, body("product_id", product, "unit_id", unit, "qty", qty, "unit_price_minor", minor));
        sale.put("client_sale_id", UUID.randomUUID());
        sale.put("occurred_at", at.toString());
        sale.put("recorded_offline", true);
        sale.put("prices_as_of", at.toString());
        return post("/sales", sale, STAFF);
    }

    void wholesaleNow(UUID product, long minor) {
        ok(api.call(
                HttpMethod.PUT,
                "/products/" + product + "/wholesale-prices",
                Map.of("wholesale_list_id", wholesale, "wholesale_prices", List.of(Map.of("price_minor", minor))),
                OWNER,
                "*",
                Map.of("Idempotency-Key", UUID.randomUUID().toString())));
    }

    @Test
    void aPriceTypedWithNoNetworkBeforeARiseOfTheSameDayIsNotMarked() {
        UUID item = item("LATE-RISE", 5_000, 9_000);
        price(item, 6_000);
        Instant first = Instant.now();
        wholesaleNow(item, 7_000);
        Instant second = Instant.now();
        wholesaleNow(item, 8_000);
        for (UUID list : new UUID[] {null, wholesale}) {
            assertThat(tooLow(late(list, item, piece, 6_500, first))).isEmpty();
            assertThat(tooLow(late(list, item, piece, 5_900, first))).hasSize(1);
            assertThat(tooLow(late(list, item, piece, 7_500, second))).isEmpty();
            assertThat(tooLow(late(list, item, piece, 6_500, second))).hasSize(1);
            assertThat(tooLow(late(list, item, piece, 7_500, Instant.now()))).hasSize(1);
        }
    }

    /** No list limited these items when they were sold: the first price, the first break and the first package came later. */
    @Test
    void aPriceFirstSetAfterALateSaleDoesNotMarkIt() {
        UUID first = item("LATE-FIRST", 5_000, 9_000);
        UUID breaks = item("LATE-BREAK", 5_000, 9_000);
        UUID pack = cable("LATE-PACK", 5_000, 9_000, "100", null);
        UUID both = cable("LATE-BOTH", 5_000, 9_000, "100", null);
        price(both, 7_000);
        Instant sold = Instant.now();
        price(first, 7_000);
        price(wholesale, breaks, piece, "10", 7_000);
        price(wholesale, pack, roll, "0", 700_000);
        price(wholesale, both, roll, "0", 750_000);
        price(wholesale, both, piece, "3", 7_900);
        Instant after = Instant.now();
        for (UUID list : new UUID[] {null, wholesale}) {
            for (UUID item : List.of(first, breaks, pack)) {
                assertThat(tooLow(late(list, item, piece, "5", 6_500, sold))).isEmpty();
                assertThat(tooLow(late(list, item, piece, "5", 6_500, after))).hasSize(1);
                // The retail rule counted then too, and the mark says that one.
                assertThat(tooLow(late(list, item, piece, "5", 5_200, sold)))
                        .singleElement()
                        .asString()
                        .contains("minimum profit");
            }
            // The package followed the piece then, and the piece had one price for any quantity.
            assertThat(tooLow(late(list, both, roll, "1", 710_000, sold))).isEmpty();
            assertThat(tooLow(late(list, both, roll, "1", 690_000, sold))).hasSize(1);
            assertThat(tooLow(late(list, both, roll, "1", 710_000, after))).hasSize(1);
            assertThat(tooLow(late(list, both, piece, "3", 7_100, sold))).isEmpty();
            assertThat(tooLow(late(list, both, piece, "3", 6_900, sold))).hasSize(1);
        }
    }

    /** The list had no price for the item when it was sold, so its set did not count for it yet (issue #1804). */
    @Test
    void aFirstPriceInAListWithItsOwnSetDoesNotMarkALateSale() {
        bands(
                500L,
                set("Test Cables", 300, List.of(category), List.of()),
                set("Test Set", 1_000, List.of(), List.of(wholesale)));
        UUID item = item("LATE-OWN-SET", 5_000, 9_000);
        Instant sold = Instant.now();
        price(item, 7_000);
        Instant after = Instant.now();
        assertThat(tooLow(late(wholesale, item, piece, 5_500, sold))).isEmpty();
        assertThat(tooLow(late(wholesale, item, piece, 5_200, sold))).hasSize(1);
        assertThat(tooLow(late(wholesale, item, piece, 5_500, after))).hasSize(1);
        assertThat(tooLow(late(wholesale, item, piece, 6_000, after))).isEmpty();
    }

    @Test
    void aLateSaleIsCountedByTheLowerOfTheLimitsOfThenAndNow() {
        UUID item = item("LATE-LEAK", 5_000, 9_000);
        price(item, 6_000);
        Instant sold = Instant.now();
        wholesaleNow(item, 8_000);
        // 100 short of 6,000 on each of 500, not 2,100 short of 8,000.
        assertThat(tooLow(late(null, item, piece, "500", 5_900, sold))).hasSize(1);
        assertThat(belowFloor()).singleElement().asString().contains("1 item was", "UGX 50,000");
        assertThat(tooLow(late(wholesale, item, piece, "500", 5_900, sold))).hasSize(1);
        assertThat(belowFloor()).singleElement().asString().contains("UGX 100,000");
        // The limit of now where that one is lower.
        Instant dear = Instant.now();
        wholesaleNow(item, 6_000);
        assertThat(tooLow(late(null, item, piece, "500", 5_900, dear))).hasSize(1);
        assertThat(belowFloor()).singleElement().asString().contains("UGX 150,000");
    }

    @Test
    void aLateSaleIsJudgedByTheBuyingPriceOfItsOwnMoment() {
        UUID item = item("LATE-COST", 5_000, 9_000);
        Instant before = Instant.now();
        created(walkIn(item, piece, "10", null, STAFF));
        bought(item, "4990", 6_000);
        Instant between = Instant.now();
        bought(item, "9980", 8_000);
        // The average was 5,000, then 5,500, and is 6,750 now; the least profit is 300.
        assertThat(tooLow(late(null, item, piece, 5_300, before))).isEmpty();
        assertThat(tooLow(late(null, item, piece, 5_299, before))).hasSize(1);
        assertThat(tooLow(late(null, item, piece, 5_800, between))).isEmpty();
        assertThat(tooLow(late(null, item, piece, 5_799, between))).hasSize(1);
        assertThat(tooLow(late(null, item, piece, 5_800, Instant.now()))).hasSize(1);
    }

    // ---- lists that price other units ---------------------------------------------------------

    /** Changes the roll of the item: its size, or whether it is sold. */
    void roll(UUID product, Map<String, Object> change) {
        String version = null;
        for (JsonNode u :
                api.get("/products/" + product + "/units", ADMIN).getBody().get("items")) {
            if (u.get("unit_id").asString().equals(roll.toString())) {
                version = u.get("version").asString();
            }
        }
        ok(api.call(
                HttpMethod.PATCH,
                "/products/" + product + "/units/" + roll,
                change,
                ADMIN,
                "*",
                Map.of("If-Match", String.valueOf(version))));
    }

    @Test
    void aPriceForAPackageThatIsSwitchedOffStillLimitsThePiece() {
        UUID cable = cable("PACK-OFF", 5_000, 9_000, "100", null);
        price(wholesale, cable, roll, "0", 650_000);
        UUID one = list("Test One Buyer");
        buyer("Test Buyer 01", "price_list_id", one);
        price(one, cable, piece, "0", 5_500);
        roll(cable, Map.of("active", false));
        assertThat(lowest(null, null, cable, piece, "1", "owner_price", STAFF)).isEqualTo(6_500);
        refused(walkIn(cable, piece, "1", 6_499L, STAFF));
        // A price in use goes before one that is not, also when it is more: in another list, and in the same one.
        price(list("Test Other"), cable, piece, "0", 7_200);
        assertThat(lowest(null, null, cable, piece, "1", "owner_price", STAFF)).isEqualTo(7_200);
        UUID box = api.unit("lf-box");
        created(api.post(
                "/products/" + cable + "/units", body("unit_id", box, "factor", "10", "purpose", "both"), ADMIN));
        price(wholesale, cable, box, "0", 70_000);
        assertThat(lowest(null, null, cable, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
    }

    /** A list whose only price is for a package that is switched off does not hide a price in use of a later step (review of #1805). */
    @Test
    void aPackageThatIsSwitchedOffDoesNotWinTheStep() {
        UUID nobodys = cable("STEP-PACK-OFF", 5_000, 9_000, "100", null);
        price(wholesale, nobodys, roll, "0", 550_000);
        UUID main = list("Test Main");
        pricing(buyer("Test Buyer 01", "price_list_id", main), Map.of());
        price(main, nobodys, piece, "0", 7_000);
        roll(nobodys, Map.of("active", false));
        assertThat(lowest(null, null, nobodys, piece, "1", "owner_price", STAFF))
                .isEqualTo(7_000);
    }

    @Test
    void aPackageThatIsSwitchedOffInTheListOfAGroupDoesNotHideTheOneOfACustomer() {
        UUID item = cable("STEP-GROUP-OFF", 5_000, 9_000, "100", null);
        UUID shops = list("Test Shops");
        group("Test Shops", shops);
        price(shops, item, roll, "0", 550_000);
        UUID one = list("Test One Buyer");
        buyer("Test Buyer 02", "price_list_id", one);
        price(one, item, piece, "0", 7_000);
        roll(item, Map.of("active", false));
        assertThat(lowest(null, null, item, piece, "1", "owner_price", STAFF)).isEqualTo(7_000);
    }

    @Test
    void listsThatPriceDifferentUnitsAreComparedInTheUnitSold() {
        UUID cable = cable("TWO-UNITS", 5_000, 9_000, "100", null);
        price(cable, 7_000);
        UUID other = list("Test Other");
        price(other, cable, roll, "0", 650_000);
        assertThat(lowest(null, null, cable, piece, "1", "owner_price", STAFF)).isEqualTo(6_500);
        assertThat(lowest(null, null, cable, roll, "1", "owner_price", STAFF)).isEqualTo(650_000);
    }

    @Test
    void aPackageIsWorkedOutFromAnotherPackage() {
        UUID cable = cable("OTHER-PACK", 5_000, 9_000, "100", null);
        UUID box = api.unit("lf-box");
        created(api.post(
                "/products/" + cable + "/units", body("unit_id", box, "factor", "8", "purpose", "both"), ADMIN));
        price(wholesale, cable, roll, "0", 650_050);
        // 8 of the 100 pieces: 52,004 a box.
        assertThat(lowest(null, null, cable, box, "1", "owner_price", STAFF)).isEqualTo(52_004);
        assertThat(lowest(wholesale, null, cable, box, "1", "owner_price", STAFF))
                .isEqualTo(52_004);
    }
}
