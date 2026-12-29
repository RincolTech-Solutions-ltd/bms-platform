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
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Wholesale prices filled in where an item is added (Quick add) or restocked (Buy stock), issue #1613, ADR-243: the item, its
 * stock and its wholesale prices in one save, all or nothing and never twice; the list Wholesale there from the start without
 * anyone making it, and never a second list; a price that counts at once, also one changed on its first day; who may set one;
 * and the sale a phone took from the new price with no network. Every name and amount is fabricated.
 */
class RetailWholesaleWithStockIT extends IntegrationTest {

    static final String SETTINGS = "core.settings.manage";
    static final String OWNER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use,retail.price.override";
    static final String NO_LISTS = ADMIN;
    static final String NO_PROFIT = OWNER.replace(",retail.profit.read", "");

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID hq;
    UUID metre;
    UUID roll;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-wholesale", false, true);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        capabilities(Map.of("price_lists", true, "units", true));
        metre = api.unit("u-metre");
        roll = api.unit("u-roll");
    }

    // ---- helpers ---------------------------------------------------------------------------

    void capabilities(Map<String, Boolean> on) {
        String etag = api.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                on,
                SETTINGS,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    static Map<String, Object> body(Object... pairs) {
        Map<String, Object> b = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            b.put((String) pairs[i], pairs[i + 1]);
        }
        return b;
    }

    static Map<String, Object> price(UUID unit, long minor) {
        return unit == null ? body("price_minor", minor) : body("unit_id", unit, "price_minor", minor);
    }

    static Map<String, Object> clear(UUID unit) {
        return unit == null ? body("clear", true) : body("unit_id", unit, "clear", true);
    }

    /** A cable sold by the metre (cost 1,000, sells at 1,500) and by the roll of 100. */
    Map<String, Object> cable(String name, Object... more) {
        Map<String, Object> b = body(
                "description",
                name,
                "unit_id",
                metre,
                "cost_minor",
                1_000,
                "sell_minor",
                1_500,
                "qty",
                "500",
                "branch_id",
                hq,
                "packs",
                List.of(body("unit_id", roll, "factor", "100", "purpose", "both", "sell_minor", 140_000)));
        b.putAll(body(more));
        return b;
    }

    ResponseEntity<JsonNode> quickAdd(Map<String, Object> b) {
        return quickAdd(b, OWNER, UUID.randomUUID().toString());
    }

    ResponseEntity<JsonNode> quickAdd(Map<String, Object> b, String perms, String key) {
        return api.postKeyed("/quick-add", b, perms, "*", key);
    }

    static UUID productOf(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return UUID.fromString(r.getBody().get("product_id").asString());
    }

    Map<String, Object> delivery(UUID product, List<Map<String, Object>> prices, Object... more) {
        Map<String, Object> line = body(
                "product_id",
                product,
                "cost_minor",
                1_000,
                "qty_by_branch",
                List.of(Map.of("branch_id", hq, "qty", "10")),
                "wholesale_prices",
                prices);
        Map<String, Object> b = body(
                "purchased_on",
                LocalDate.now(BusinessClock.DEFAULT_ZONE).toString(),
                "payment_method",
                "bank",
                "lines",
                List.of(line));
        b.putAll(body(more));
        return b;
    }

    ResponseEntity<JsonNode> buy(Map<String, Object> b) {
        return api.postKeyed("/purchases", b, OWNER, "*", UUID.randomUUID().toString());
    }

    long count(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    long lists() {
        return count("SELECT count(*) FROM retail_price_lists WHERE tenant_id = ?", t.tenantId());
    }

    /** What a sale of the product in the unit takes from the list now, or -1 when the list has no price for it. */
    long listed(UUID list, UUID product, UUID unit) {
        ResponseEntity<JsonNode> r = api.get("/price-lists/" + list + "/items?limit=200&product_id=" + product, OWNER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        long found = -1;
        for (JsonNode i : r.getBody().get("items")) {
            if (unit.toString().equals(i.get("unit_id").asString())) {
                assertThat(found).as("one price per unit at a time").isEqualTo(-1);
                assertThat(i.get("status").asString()).isEqualTo("current");
                found = i.get("price_minor").asLong();
            }
        }
        return found;
    }

    UUID listOf(ResponseEntity<JsonNode> r) {
        return UUID.fromString(r.getBody().get("wholesale").get("price_list_id").asString());
    }

    UUID list(String name) {
        return RetailTestSupport.id(api.post("/price-lists", Map.of("name", name), OWNER));
    }

    void switchOff(UUID list) {
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PATCH,
                "/price-lists/" + list,
                Map.of("active", false),
                OWNER,
                "*",
                Map.of(
                        "If-Match",
                        api.get("/price-lists/" + list, OWNER).getHeaders().getETag()));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    static String field(ResponseEntity<JsonNode> r) {
        return r.getBody().get("errors").get(0).get("field").asString();
    }

    static String errorCode(ResponseEntity<JsonNode> r) {
        return r.getBody().get("errors").get(0).get("code").asString();
    }

    /** A cash sale of 1 taken with no network half an hour ago, at {@code minor} from the list. */
    ResponseEntity<JsonNode> soldOffline(UUID product, UUID unit, long minor, UUID list, String perms) {
        Instant at = Instant.now().minus(Duration.ofMinutes(30));
        return api.postKeyed(
                "/sales",
                body(
                        "branch_id",
                        hq,
                        "payment_method",
                        "cash",
                        "price_list_id",
                        list,
                        "lines",
                        List.of(body("product_id", product, "unit_id", unit, "qty", "1", "unit_price_minor", minor)),
                        "client_sale_id",
                        UUID.randomUUID(),
                        "occurred_at",
                        at.toString(),
                        "recorded_offline",
                        true,
                        "prices_as_of",
                        at.minus(Duration.ofHours(1)).toString()),
                perms,
                "*",
                UUID.randomUUID().toString());
    }

    static List<String> clashKinds(ResponseEntity<JsonNode> sale) {
        assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.CREATED);
        List<String> kinds = new ArrayList<>();
        sale.getBody()
                .get("device")
                .get("clashes")
                .forEach(c -> kinds.add(c.get("kind").asString()));
        return kinds;
    }

    // ---- Quick add -------------------------------------------------------------------------

    @Test
    void quickAddMakesTheItemItsStockAndItsWholesalePricesInOneSaveAndWholesaleIsMadeOnce() {
        ResponseEntity<JsonNode> r =
                quickAdd(cable("Test Cable A", "wholesale_prices", List.of(price(null, 1_300), price(roll, 125_000))));
        UUID product = productOf(r);
        JsonNode saved = r.getBody().get("wholesale");
        assertThat(saved.get("price_list").asString()).isEqualTo("Wholesale");
        assertThat(saved.get("prices")).hasSize(2);
        assertThat(saved.get("prices").get(1).get("unit").asString()).isEqualTo("u-roll");
        assertThat(saved.get("prices").get(0).get("below_cost").asBoolean()).isFalse();
        UUID wholesale = listOf(r);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_300);
        assertThat(listed(wholesale, product, roll)).isEqualTo(125_000);
        // The sale that chooses the list takes the price at once.
        ResponseEntity<JsonNode> sale = api.postKeyed(
                "/sales",
                body(
                        "branch_id",
                        hq,
                        "payment_method",
                        "cash",
                        "price_list_id",
                        wholesale,
                        "lines",
                        List.of(body("product_id", product, "unit_id", roll, "qty", "2"))),
                OWNER,
                "*",
                UUID.randomUUID().toString());
        assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sale.getBody().get("total_minor").asLong()).isEqualTo(250_000);
        // The next item goes in the same list.
        assertThat(listOf(quickAdd(cable("Test Cable B", "wholesale_prices", List.of(price(null, 1_200))))))
                .isEqualTo(wholesale);
        assertThat(lists()).isEqualTo(1);
    }

    @Test
    void aSaveSentAgainAfterAnUnsureAnswerSavesNothingTwice() {
        String key = UUID.randomUUID().toString();
        Map<String, Object> b = cable("Test Cable Again", "wholesale_prices", List.of(price(null, 1_300)));
        ResponseEntity<JsonNode> first = quickAdd(b, OWNER, key);
        ResponseEntity<JsonNode> again = quickAdd(b, OWNER, key);
        assertThat(productOf(again)).isEqualTo(productOf(first));
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(count("SELECT count(*) FROM retail_price_list_items WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        // The same key with another wholesale price is another request, never answered as this one.
        b.put("wholesale_prices", List.of(price(null, 1_250)));
        assertThat(quickAdd(b, OWNER, key).getStatusCode().is4xxClientError()).isTrue();
    }

    @Test
    void aDeliverySentAgainAfterAnUnsureAnswerSavesItsStockAndItsPricesOnce() {
        UUID product = productOf(quickAdd(cable("Test Cable Twice")));
        String key = UUID.randomUUID().toString();
        Map<String, Object> b = delivery(product, List.of(price(null, 1_300), price(roll, 126_000)));
        long purchases = count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId());
        long moves = count("SELECT count(*) FROM retail_stock_movements WHERE tenant_id = ?", t.tenantId());
        ResponseEntity<JsonNode> first = api.postKeyed("/purchases", b, OWNER, "*", key);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> again = api.postKeyed("/purchases", b, OWNER, "*", key);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(listOf(again)).isEqualTo(listOf(first));
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(purchases + 1);
        assertThat(count("SELECT count(*) FROM retail_stock_movements WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(moves + 1);
        assertThat(lists()).isEqualTo(1);
        assertThat(count("SELECT count(*) FROM retail_price_list_items WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(2);
    }

    @Test
    void aListCalledWholesaleInOtherLettersIsTheOneAmongSeveral() {
        list("Test Contractors");
        UUID capitals = list("WHOLESALE");
        ResponseEntity<JsonNode> r =
                quickAdd(cable("Test Cable Capitals", "wholesale_prices", List.of(price(null, 1_300))));
        productOf(r);
        assertThat(listOf(r)).isEqualTo(capitals);
        assertThat(lists()).isEqualTo(2);
    }

    @Test
    void aRefusedWholesalePriceSavesNeitherTheItemNorItsStockNorAList() {
        UUID box = api.unit("u-box");
        ResponseEntity<JsonNode> r = quickAdd(
                cable("Test Cable Refused", "wholesale_prices", List.of(price(null, 1_300), price(box, 9_000))));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(r)).isEqualTo("wholesale_prices[1].unit_id");
        assertThat(errorCode(r)).isEqualTo("unknown_pack_unit");
        assertThat(count("SELECT count(*) FROM retail_products WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        assertThat(lists()).isZero();
        // Both a price and clear, neither, and one unit twice are each refused before anything is made.
        for (List<Map<String, Object>> wrong : List.of(
                List.of(body("price_minor", 1_300, "clear", true)),
                List.<Map<String, Object>>of(body()),
                List.of(price(roll, 1), price(roll, 2)))) {
            assertThat(quickAdd(cable("Test Cable Refused", "wholesale_prices", wrong))
                            .getStatusCode())
                    .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        }
    }

    @Test
    void onlyWhoMayChangePriceListsSetsOneAndAnOldRequestWorksAsBefore() {
        Map<String, Object> b = cable("Test Cable Clerk", "wholesale_prices", List.of(price(null, 1_300)));
        assertThat(quickAdd(b, NO_LISTS, UUID.randomUUID().toString()).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(count("SELECT count(*) FROM retail_products WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        b.remove("wholesale_prices");
        ResponseEntity<JsonNode> old = quickAdd(b, NO_LISTS, UUID.randomUUID().toString());
        UUID product = productOf(old);
        assertThat(old.getBody().has("wholesale")).isFalse();
        assertThat(lists()).isZero();
        // The same on Buy stock.
        ResponseEntity<JsonNode> r = api.postKeyed(
                "/purchases",
                delivery(product, List.of(price(null, 1_300))),
                NO_LISTS,
                "*",
                UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        // Whoever sets one but may not see profit is not told that it is below cost.
        ResponseEntity<JsonNode> blind = api.postKeyed(
                "/purchases",
                delivery(product, List.of(price(null, 900))),
                NO_PROFIT,
                "*",
                UUID.randomUUID().toString());
        assertThat(blind.getStatusCode()).as("%s", blind.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(blind.getBody().get("wholesale").get("prices").get(0).has("below_cost"))
                .isFalse();
        assertThat(buy(delivery(product, List.of(price(null, 900))))
                        .getBody()
                        .get("wholesale")
                        .get("prices")
                        .get(0)
                        .get("below_cost")
                        .asBoolean())
                .isTrue();
    }

    @Test
    void withPriceListsOffAWholesalePriceIsRefusedAndNothingIsSaved() {
        capabilities(Map.of("price_lists", false));
        ResponseEntity<JsonNode> r = quickAdd(cable("Test Cable Off", "wholesale_prices", List.of(price(null, 1_300))));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(r.getBody().get("code").asString()).isEqualTo("capability_not_enabled");
        assertThat(count("SELECT count(*) FROM retail_products WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    // ---- The list --------------------------------------------------------------------------

    ResponseEntity<JsonNode> open(String perms) {
        return api.call(HttpMethod.PUT, "/price-lists/wholesale", null, perms, "*", Map.of());
    }

    @Test
    void openingWholesaleOnPriceListsMakesItOnceOnlyForABusinessWithNoList() {
        assertThat(api.get("/price-lists", OWNER).getBody().get("items")).isEmpty();
        ResponseEntity<JsonNode> r = open(OWNER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("name").asString()).isEqualTo("Wholesale");
        assertThat(r.getBody().get("prices_today").asInt()).isZero();
        assertThat(open(OWNER).getBody().get("id")).isEqualTo(r.getBody().get("id"));
        assertThat(lists()).isEqualTo(1);
        assertThat(open(NO_LISTS).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void aBusinessThatHasAListGetsNoSecondOneAndNothingIsSwitchedOn() {
        UUID trade = list("Test Trade");
        ResponseEntity<JsonNode> one =
                quickAdd(cable("Test Cable One", "wholesale_prices", List.of(price(null, 1_300))));
        productOf(one);
        assertThat(listOf(one)).isEqualTo(trade);
        assertThat(open(OWNER).getBody().get("id").asString()).isEqualTo(trade.toString());
        // Two that are on and neither called Wholesale: the person chooses, nothing is guessed or made.
        UUID other = list("Test Contractors");
        ResponseEntity<JsonNode> two =
                quickAdd(cable("Test Cable Two", "wholesale_prices", List.of(price(null, 1_300))));
        assertThat(two.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(two)).isEqualTo("wholesale_list_id");
        ResponseEntity<JsonNode> chosen = quickAdd(
                cable("Test Cable Two", "wholesale_list_id", other, "wholesale_prices", List.of(price(null, 1_300))));
        productOf(chosen);
        assertThat(listOf(chosen)).isEqualTo(other);
        // Every list off: refused, none switched on, none made.
        switchOff(trade);
        switchOff(other);
        for (UUID named : new UUID[] {null, other}) {
            ResponseEntity<JsonNode> off = quickAdd(cable(
                    "Test Cable Three", "wholesale_list_id", named, "wholesale_prices", List.of(price(null, 1_300))));
            assertThat(off.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        }
        assertThat(open(OWNER).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(lists()).isEqualTo(2);
        assertThat(count("SELECT count(*) FROM retail_price_lists WHERE tenant_id = ? AND active", t.tenantId()))
                .isZero();
    }

    @Test
    void anotherBusinesssListIsNeverUsed() {
        TestDatabase.Fixture elsewhere = TestDatabase.tenant("retail-wholesale-b", false, true);
        UUID theirs = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO retail_price_lists (id, tenant_id, name, currency) VALUES (?, ?, 'Wholesale', 'UGX')")
                .params(theirs, elsewhere.tenantId())
                .update();
        ResponseEntity<JsonNode> r = quickAdd(cable(
                "Test Cable Named", "wholesale_list_id", theirs, "wholesale_prices", List.of(price(null, 1_300))));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        ResponseEntity<JsonNode> own =
                quickAdd(cable("Test Cable Named", "wholesale_prices", List.of(price(null, 1_300))));
        productOf(own);
        assertThat(listOf(own)).isNotEqualTo(theirs);
        assertThat(count("SELECT count(*) FROM retail_price_list_items WHERE tenant_id = ?", elsewhere.tenantId()))
                .isZero();
    }

    @Test
    void phonesThatEachMakeTheFirstListAtOnceShareOne() throws Exception {
        try (ExecutorService pool = Executors.newFixedThreadPool(6)) {
            List<Future<ResponseEntity<JsonNode>>> sends = new ArrayList<>();
            for (int i = 0; i < 6; i++) {
                Map<String, Object> b = cable(
                        "Test Cable Phone " + i,
                        "wholesale_list_ref",
                        UUID.randomUUID(),
                        "wholesale_prices",
                        List.of(price(null, 1_300)));
                sends.add(pool.submit(() -> quickAdd(b)));
            }
            List<UUID> used = new ArrayList<>();
            for (Future<ResponseEntity<JsonNode>> f : sends) {
                productOf(f.get());
                used.add(listOf(f.get()));
            }
            assertThat(used.stream().distinct()).hasSize(1);
        }
        assertThat(lists()).isEqualTo(1);
    }

    // ---- The item's own page (issue #1628) -------------------------------------------------

    ResponseEntity<JsonNode> onItsPage(UUID product, List<Map<String, Object>> prices, String perms, String key) {
        return api.call(
                HttpMethod.PUT,
                "/products/" + product + "/wholesale-prices",
                body("wholesale_prices", prices),
                perms,
                "*",
                Map.of("Idempotency-Key", key));
    }

    ResponseEntity<JsonNode> onItsPage(UUID product, List<Map<String, Object>> prices) {
        return onItsPage(product, prices, OWNER, UUID.randomUUID().toString());
    }

    @Test
    void anItemsPageSetsChangesAndTakesOffItsWholesalePricesAndNeverTouchesTheItem() {
        UUID product = productOf(quickAdd(cable("Test Cable Page")));
        ResponseEntity<JsonNode> before = api.get("/products/" + product, ADMIN);
        ResponseEntity<JsonNode> r = onItsPage(product, List.of(price(null, 1_300), price(roll, 125_000)));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("price_list").asString()).isEqualTo("Wholesale");
        assertThat(r.getBody().get("prices")).hasSize(2);
        UUID wholesale = UUID.fromString(r.getBody().get("price_list_id").asString());
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_300);
        assertThat(listed(wholesale, product, roll)).isEqualTo(125_000);

        assertThat(onItsPage(product, List.of(price(null, 1_250), clear(roll))).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_250);
        assertThat(listed(wholesale, product, roll)).isEqualTo(-1);

        // What the item sells for, and the version a price change goes over, are as they were.
        ResponseEntity<JsonNode> after = api.get("/products/" + product, ADMIN);
        assertThat(after.getBody().get("sell_minor").asLong()).isEqualTo(1_500);
        assertThat(after.getHeaders().getETag()).isEqualTo(before.getHeaders().getETag());

        // And a new selling price leaves the wholesale price alone.
        assertThat(api.editPrices(product, body("sell_minor", 1_800, "reason", "Changed in a test"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_250);
        assertThat(lists()).isEqualTo(1);
    }

    @Test
    void anItemsPageSentAgainAfterAnUnsureAnswerSavesOnceAndIsAnsweredTheSame() {
        UUID product = productOf(quickAdd(cable("Test Cable Page Again")));
        String key = UUID.randomUUID().toString();
        List<Map<String, Object>> prices = List.of(price(null, 1_300));
        ResponseEntity<JsonNode> first = onItsPage(product, prices, OWNER, key);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> again = onItsPage(product, prices, OWNER, key);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(again.getBody()).isEqualTo(first.getBody());
        assertThat(count("SELECT count(*) FROM retail_price_list_items WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
    }

    @Test
    void anItemsPageRefusesWhatQuickAddAndBuyStockRefuseAndMakesNoList() {
        UUID product = productOf(quickAdd(cable("Test Cable Page Refused")));
        List<Map<String, Object>> prices = List.of(price(null, 1_300));
        assertThat(onItsPage(product, prices, NO_LISTS, UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(onItsPage(UUID.randomUUID(), prices).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        ResponseEntity<JsonNode> unit = onItsPage(product, List.of(price(api.unit("u-box-page"), 9_000)));
        assertThat(unit.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(unit)).isEqualTo("wholesale_prices[0].unit_id");
        assertThat(onItsPage(product, List.of()).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(onItsPage(product, List.of(price(roll, 1), price(roll, 2))).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(lists()).as("nothing is made by a refusal").isZero();

        UUID trade = list("Test Trade Page");
        LocalDate later = LocalDate.now(BusinessClock.DEFAULT_ZONE).plusDays(20);
        assertThat(api.post(
                                "/price-lists/" + trade + "/items",
                                body(
                                        "product_id",
                                        product,
                                        "unit_id",
                                        metre,
                                        "price_minor",
                                        1_200,
                                        "valid_from",
                                        later.toString()),
                                OWNER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(errorCode(onItsPage(product, prices))).isEqualTo("price_item_dated");

        capabilities(Map.of("price_lists", false));
        assertThat(onItsPage(product, prices).getStatusCode().is4xxClientError())
                .isTrue();
    }

    @Test
    void anotherBusinesssItemIsNotThereAndASuspendedBusinessChangesNothing() {
        UUID product = productOf(quickAdd(cable("Test Cable Ours")));
        List<Map<String, Object>> prices = List.of(price(null, 1_300));
        TestDatabase.Fixture other = TestDatabase.tenant("retail-wholesale-other", false, true);
        RetailTestSupport theirs = new RetailTestSupport(http, other);
        String etag =
                theirs.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        assertThat(theirs.call(
                                HttpMethod.PUT,
                                "/settings/capabilities",
                                Map.of("price_lists", true),
                                SETTINGS,
                                "*",
                                etag == null ? Map.of() : Map.of("If-Match", etag))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(theirs.call(
                                HttpMethod.PUT,
                                "/products/" + product + "/wholesale-prices",
                                body("wholesale_prices", prices),
                                OWNER,
                                "*",
                                Map.of("Idempotency-Key", UUID.randomUUID().toString()))
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(count("SELECT count(*) FROM retail_price_lists WHERE tenant_id = ?", other.tenantId()))
                .isZero();

        TestDatabase.owner()
                .sql("UPDATE tenants SET status = 'suspended' WHERE id = ?")
                .param(t.tenantId())
                .update();
        ResponseEntity<JsonNode> suspended = onItsPage(product, prices);
        assertThat(suspended.getStatusCode()).isEqualTo(HttpStatus.LOCKED);
        assertThat(suspended.getBody().get("code").asString()).isEqualTo("tenant_suspended");
        assertThat(lists()).isZero();
    }

    // ---- Buy stock -------------------------------------------------------------------------

    @Test
    void buyStockChangesClearsAndLeavesAPriceAndItCountsTheSameDay() {
        ResponseEntity<JsonNode> made = quickAdd(
                cable("Test Cable Restock", "wholesale_prices", List.of(price(null, 1_300), price(roll, 125_000))));
        UUID product = productOf(made);
        UUID wholesale = listOf(made);

        ResponseEntity<JsonNode> r = buy(delivery(product, List.of(price(null, 1_350))));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(r.getBody().get("wholesale").get("prices")).hasSize(1);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_350);
        assertThat(listed(wholesale, product, roll))
                .as("not sent, so as it was")
                .isEqualTo(125_000);

        long rows = count("SELECT count(*) FROM retail_price_list_items WHERE tenant_id = ?", t.tenantId());
        assertThat(buy(delivery(product, List.of(price(null, 1_350)))).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(count("SELECT count(*) FROM retail_price_list_items WHERE tenant_id = ?", t.tenantId()))
                .as("the same price again changes nothing")
                .isEqualTo(rows);

        ResponseEntity<JsonNode> cleared = buy(delivery(product, List.of(clear(roll))));
        assertThat(cleared.getStatusCode()).as("%s", cleared.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(cleared.getBody().get("wholesale").get("prices").get(0).has("price_minor"))
                .isFalse();
        assertThat(listed(wholesale, product, roll)).isEqualTo(-1);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_350);
        // Set again on the day it was taken off.
        assertThat(buy(delivery(product, List.of(price(roll, 120_000)))).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(listed(wholesale, product, roll)).isEqualTo(120_000);
        assertThat(api.get("/price-lists", OWNER)
                        .getBody()
                        .get("items")
                        .get(0)
                        .get("prices_today")
                        .asInt())
                .isEqualTo(2);
    }

    @Test
    void aPriceWithDatesIsLeftToPriceListsAndTheDeliveryIsNotHalfSaved() {
        UUID product = productOf(quickAdd(cable("Test Cable Dated")));
        UUID trade = list("Test Trade");
        LocalDate later = LocalDate.now(BusinessClock.DEFAULT_ZONE).plusDays(20);
        assertThat(api.post(
                                "/price-lists/" + trade + "/items",
                                body(
                                        "product_id",
                                        product,
                                        "unit_id",
                                        metre,
                                        "price_minor",
                                        1_200,
                                        "valid_from",
                                        later.toString()),
                                OWNER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(api.get("/price-lists/" + trade, OWNER)
                        .getBody()
                        .get("prices_today")
                        .asInt())
                .as("a price still to start does not count today")
                .isZero();
        long before = count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId());
        ResponseEntity<JsonNode> r = buy(delivery(product, List.of(price(null, 1_300))));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(errorCode(r)).isEqualTo("price_item_dated");
        assertThat(field(r)).isEqualTo("lines[0].wholesale_prices[0].price_minor");
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(before);
    }

    @Test
    void anEditedDeliveryKeepsTheWholesalePricesTypedInIt() {
        UUID product = productOf(quickAdd(cable("Test Cable Edited")));
        ResponseEntity<JsonNode> first = buy(delivery(product, List.of(price(null, 1_300))));
        UUID wholesale = listOf(first);
        ResponseEntity<JsonNode> edited = api.postKeyed(
                "/purchases/" + RetailTestSupport.id(first) + "/replace",
                delivery(product, List.of(price(null, 1_280))),
                OWNER,
                "*",
                UUID.randomUUID().toString());
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_280);
    }

    // ---- With no network -------------------------------------------------------------------

    @Test
    void aSaleTakenOfflineFromTheListMadeOnThePhoneIsPricedFromTheRealList() {
        UUID listRef = UUID.randomUUID();
        UUID itemRef = UUID.randomUUID();
        Instant at = Instant.now().minus(Duration.ofHours(1));
        ResponseEntity<JsonNode> added = quickAdd(cable(
                "Test Cable Offline",
                "client_ref",
                itemRef,
                "wholesale_list_ref",
                listRef,
                "wholesale_prices",
                List.of(price(null, 1_300)),
                "offline",
                body(
                        "occurred_at",
                        at.toString(),
                        "online_as_of",
                        at.minus(Duration.ofHours(1)).toString())));
        productOf(added);
        ResponseEntity<JsonNode> sale = soldOffline(itemRef, null, 1_300, listRef, OWNER);
        assertThat(clashKinds(sale)).isEmpty();
        assertThat(sale.getBody().get("price_list_id").asString())
                .isEqualTo(listOf(added).toString());
        // A second entry kept on the same phone names the same list by the same temporary id.
        assertThat(listOf(quickAdd(cable(
                        "Test Cable Offline 2",
                        "wholesale_list_ref",
                        listRef,
                        "wholesale_prices",
                        List.of(price(null, 1_310))))))
                .isEqualTo(listOf(added));
    }

    @Test
    void anOfflineSaleKeepsThePriceChargedWhenTheListPriceOrTheListIsGone() {
        ResponseEntity<JsonNode> added =
                quickAdd(cable("Test Cable Changed", "wholesale_prices", List.of(price(null, 1_300))));
        UUID product = productOf(added);
        UUID wholesale = listOf(added);
        assertThat(buy(delivery(product, List.of(price(null, 1_350)))).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        // The price the phone had, changed since on the same day: recorded as charged, marked, not called typed.
        ResponseEntity<JsonNode> was = soldOffline(product, null, 1_300, wholesale, OWNER);
        assertThat(clashKinds(was)).containsExactly("price_changed");
        assertThat(was.getBody().get("total_minor").asLong()).isEqualTo(1_300);
        assertThat(clashKinds(
                        soldOffline(product, null, 1_234, wholesale, OWNER.replace(",retail.price.override", ""))))
                .containsExactly("price_typed");
        // The list switched off, or one that never arrived: the goods are gone, so the sale is never refused.
        switchOff(wholesale);
        String clerk = OWNER.replace(",retail.price.override", "").replace(",retail.pricelist.use", "");
        ResponseEntity<JsonNode> off = soldOffline(product, null, 1_350, wholesale, clerk);
        assertThat(clashKinds(off)).containsExactly("price_changed");
        assertThat(off.getBody().get("total_minor").asLong()).isEqualTo(1_350);
        // A figure the list never had is a typed one, also when the list is off or not this seller's; and of a list
        // nobody
        // knows, nothing can be said of the price, whoever sold.
        assertThat(clashKinds(soldOffline(product, null, 1, wholesale, clerk))).contains("price_typed");
        for (String perms : List.of(clerk, OWNER)) {
            ResponseEntity<JsonNode> r = soldOffline(product, null, 1_350, UUID.randomUUID(), perms);
            assertThat(clashKinds(r)).containsExactly("price_typed");
            assertThat(r.getBody().get("device").get("clashes").toString()).contains("not here");
            assertThat(r.getBody().get("total_minor").asLong()).isEqualTo(1_350);
        }
        // At the normal price there is nothing to check.
        assertThat(clashKinds(soldOffline(product, null, 1_500, UUID.randomUUID(), clerk)))
                .isEmpty();
    }

    Map<String, Object> offlineBlock(Instant madeAt) {
        return body(
                "occurred_at",
                madeAt.toString(),
                "online_as_of",
                madeAt.minus(Duration.ofMinutes(5)).toString());
    }

    @Test
    void aDeliveryKeptOnAPhoneNeverPutsBackAPriceSetSince() {
        Instant now = Instant.now();
        ResponseEntity<JsonNode> added = quickAdd(cable(
                "Test Cable Late",
                "wholesale_prices",
                List.of(price(null, 1_300)),
                "offline",
                offlineBlock(now.minus(Duration.ofMinutes(50)))));
        UUID product = productOf(added);
        UUID wholesale = listOf(added);
        // Two kept on one phone go in the order they were made, though both arrive now.
        ResponseEntity<JsonNode> second = buy(delivery(
                product,
                List.of(price(null, 1_320), price(roll, 126_000)),
                "offline",
                offlineBlock(now.minus(Duration.ofMinutes(40)))));
        assertThat(second.getStatusCode()).as("%s", second.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_320);
        assertThat(second.getBody().get("wholesale").get("prices").get(0).has("newer_kept"))
                .isFalse();
        // Set online since, and taken off online since: both stay, the delivery is saved, and the answer says so.
        buy(delivery(product, List.of(price(null, 1_400), clear(roll))));
        long before = count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId());
        ResponseEntity<JsonNode> late = buy(delivery(
                product,
                List.of(price(null, 900), price(roll, 90_000)),
                "offline",
                offlineBlock(now.minus(Duration.ofMinutes(30)))));
        assertThat(late.getStatusCode()).as("%s", late.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(before + 1);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_400);
        assertThat(listed(wholesale, product, roll)).isEqualTo(-1);
        JsonNode prices = late.getBody().get("wholesale").get("prices");
        assertThat(prices.get(0).get("newer_kept").asBoolean()).isTrue();
        assertThat(prices.get(0).get("price_minor").asLong()).isEqualTo(1_400);
        assertThat(prices.get(1).get("newer_kept").asBoolean()).isTrue();
        assertThat(prices.get(1).has("price_minor")).isFalse();
    }

    @Test
    void pricesAPhoneShowedInWholesaleNeverGoInAListOfAnotherName() {
        list("Test Staff");
        ResponseEntity<JsonNode> r = quickAdd(cable(
                "Test Cable Ref",
                "wholesale_list_ref",
                UUID.randomUUID(),
                "wholesale_prices",
                List.of(price(null, 1_300))));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(r)).isEqualTo("wholesale_list_id");
        assertThat(count("SELECT count(*) FROM retail_products WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    // ---- A wrong price put right the same day ------------------------------------------------

    ResponseEntity<JsonNode> end(UUID list, String item, LocalDate last) {
        return api.call(
                HttpMethod.PATCH,
                "/price-lists/" + list + "/items/" + item,
                Map.of("valid_to", last.toString()),
                OWNER,
                "*",
                Map.of());
    }

    @Test
    void aWrongPriceSetTodayIsPutRightTodayOnPriceListsAndOnBuyStock() {
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        ResponseEntity<JsonNode> added =
                quickAdd(cable("Test Cable Wrong", "wholesale_prices", List.of(price(null, 13_000))));
        UUID product = productOf(added);
        UUID wholesale = listOf(added);
        // On Price lists: a new price from today takes over.
        ResponseEntity<JsonNode> right = api.post(
                "/price-lists/" + wholesale + "/items",
                body("product_id", product, "unit_id", metre, "price_minor", 1_300),
                OWNER);
        assertThat(right.getStatusCode()).as("%s", right.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_300);
        // Ended with today as its last day (as the app before this one asks), it still gives way to a new one, on Buy
        // stock
        // and on Price lists.
        assertThat(end(wholesale, right.getBody().get("id").asString(), today).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(listed(wholesale, product, metre)).as("its last day").isEqualTo(1_300);
        assertThat(buy(delivery(product, List.of(price(null, 1_310)))).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_310);
        String second = api.get("/price-lists/" + wholesale + "/items?product_id=" + product, OWNER)
                .getBody()
                .get("items")
                .get(0)
                .get("id")
                .asString();
        end(wholesale, second, today);
        ResponseEntity<JsonNode> third = api.post(
                "/price-lists/" + wholesale + "/items",
                body("product_id", product, "unit_id", metre, "price_minor", 1_320),
                OWNER);
        assertThat(third.getStatusCode()).as("%s", third.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(listed(wholesale, product, metre)).isEqualTo(1_320);
        // Stopped at once: no price from now on.
        ResponseEntity<JsonNode> stopped =
                end(wholesale, third.getBody().get("id").asString(), today.minusDays(1));
        assertThat(stopped.getStatusCode()).as("%s", stopped.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(stopped.getBody().get("status").asString()).isEqualTo("ended");
        assertThat(listed(wholesale, product, metre)).isEqualTo(-1);
        assertThat(api.get("/price-lists/" + wholesale, OWNER)
                        .getBody()
                        .get("current_items")
                        .asInt())
                .isZero();
    }

    @Test
    void oneUnitNamedTwiceInTwoWaysOrOnTwoLinesIsRefused() {
        UUID product = productOf(quickAdd(cable("Test Cable Twice")));
        ResponseEntity<JsonNode> r = buy(delivery(product, List.of(price(null, 1_300), price(metre, 1_200))));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(errorCode(r)).isEqualTo("duplicate");
        assertThat(lists()).isZero();
    }
}
