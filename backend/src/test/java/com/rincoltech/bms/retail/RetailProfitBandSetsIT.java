package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.catalogue.PriceFloorCheckLimiter;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import tools.jackson.databind.JsonNode;

/**
 * Named minimum profit band sets (issues #1064 and #1787, ADR-020 decision 5 as amended): a set attached to item categories
 * and to price lists, and the one resolution every caller shares. A price in a list: the list's set, else the cost alone. Any
 * other price: the category's set, else the general bands. The callers: the sale rule, the offline clash, the live check and the price list below_cost flag. Also the words of
 * a refusal: the lowest price allowed only to a caller who may see profit, never "above the buying price" under a band.
 * Every name and amount is fabricated.
 *
 * <p>Issue #1089: the clock is pinned, so the tests no longer depend on the hour CI runs them. It is pinned at 21:30 UTC,
 * 00:30 the next day in Africa/Kampala, the hour at which an offline sale dated two hours back once fell on the day before
 * a list price's first day.
 */
@Import(RetailProfitBandSetsIT.FixedClock.class)
class RetailProfitBandSetsIT extends IntegrationTest {

    /** 2026-10-08 00:30 in Kampala, still 2026-10-07 in UTC. */
    static final Instant NOW = Instant.parse("2026-10-07T21:30:00Z");

    @TestConfiguration
    static class FixedClock {
        @Bean
        @Primary
        Clock fixedClock() {
            return Clock.fixed(NOW, ZoneOffset.UTC);
        }
    }

    static final String SETTINGS = "core.settings.manage";
    static final String MANAGER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use";
    /** A seller on a price list who may not see profit. */
    static final String SELLER = RetailTestSupport.SALES + ",retail.pricelist.use";
    /** With price lists on, a typed price is an override: the owner and a seller who may type one, with a reason. */
    static final String OWNER = ADMIN + ",retail.price.override";

    static final String TYPER = RetailTestSupport.SALES + ",retail.price.override";

    static final ZoneId KAMPALA = ZoneId.of("Africa/Kampala");

    @Autowired
    TestRestTemplate http;

    @Autowired
    PriceFloorCheckLimiter checks;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    final Map<UUID, UUID> unitOf = new HashMap<>();
    UUID cables;
    UUID tools;
    UUID wholesale;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-band-sets", false, true);
        api = new RetailTestSupport(http, t);
        capability("price_lists", true);
        cables = api.category("Test Cables");
        tools = api.category("Test Tools");
        wholesale = list("Test Wholesale");
        // General bands: 500 on every cost from 0.
        TestDatabase.owner()
                .sql(
                        "INSERT INTO retail_profit_bands (tenant_id, from_cost_minor, min_profit_minor) VALUES (?, 0, 500)")
                .param(t.tenantId())
                .update();
    }

    // ---- helpers ---------------------------------------------------------------------------

    void capability(String key, boolean on) {
        String etag = api.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of(key, on),
                SETTINGS,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    UUID list(String name) {
        ResponseEntity<JsonNode> r = api.post("/price-lists", Map.of("name", name, "strict", false), MANAGER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    /** An item of this cost in the category, stocked up. */
    UUID item(String code, UUID category, long costMinor) {
        return item(code, category, costMinor, costMinor + 100_000);
    }

    /** As above, with its own selling price: what a line takes when its list has no price for it. */
    UUID item(String code, UUID category, long costMinor, long sellMinor) {
        UUID unit = api.unit("u-" + code.toLowerCase());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("description", "Test Product " + code);
        body.put("category_id", category);
        body.put("unit_id", unit);
        body.put("cost_minor", costMinor);
        body.put("sell_minor", sellMinor);
        UUID id = RetailTestSupport.id(api.post("/products", body, ADMIN));
        api.stockUp(t.headOffice(), id, "20");
        unitOf.put(id, unit);
        return id;
    }

    void listPrice(UUID product, long priceMinor) {
        listPrice(wholesale, product, priceMinor);
    }

    void listPrice(UUID priceList, UUID product, long priceMinor) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("product_id", product);
        body.put("unit_id", unitOf.get(product));
        body.put("price_minor", priceMinor);
        ResponseEntity<JsonNode> r = api.post("/price-lists/" + priceList + "/items", body, MANAGER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    static Map<String, Object> band(long from, long profit) {
        return Map.of("from_cost_minor", from, "min_profit_minor", profit);
    }

    static Map<String, Object> set(
            String id, String name, List<Map<String, Object>> bands, List<UUID> categories, List<UUID> lists) {
        Map<String, Object> s = new LinkedHashMap<>();
        if (id != null) {
            s.put("id", id);
        }
        s.put("name", name);
        s.put("bands", bands);
        s.put("category_ids", categories);
        s.put("price_list_ids", lists);
        return s;
    }

    ResponseEntity<JsonNode> read() {
        return api.get("/settings/profit-bands", ADMIN);
    }

    ResponseEntity<JsonNode> save(List<Map<String, Object>> sets, String etag) {
        return save(List.of(band(0, 500)), sets, etag);
    }

    ResponseEntity<JsonNode> save(List<Map<String, Object>> bands, List<Map<String, Object>> sets, String etag) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("bands", bands);
        if (sets != null) {
            body.put("sets", sets);
        }
        return api.call(
                HttpMethod.PUT,
                "/settings/profit-bands",
                body,
                ADMIN,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
    }

    /** Cables 300 on the Cables category, Wholesale 100 on the wholesale list; general 500 for everything else. */
    void standardSets() {
        ResponseEntity<JsonNode> r = save(
                List.of(
                        set(null, "Cables", List.of(band(0, 300)), List.of(cables), List.of()),
                        set(null, "Wholesale", List.of(band(0, 100)), List.of(), List.of(wholesale))),
                read().getHeaders().getETag());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    ResponseEntity<JsonNode> sell(UUID product, Long priceMinor, UUID priceList, String permissions) {
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", product);
        line.put("qty", "1");
        if (priceMinor != null) {
            line.put("unit_price_minor", priceMinor);
            line.put("price_override_reason", "Agreed with the owner in a test");
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("payment_method", "cash");
        if (priceList != null) {
            body.put("price_list_id", priceList);
        }
        body.put("lines", List.of(line));
        return api.postKeyed("/sales", body, permissions, "*", UUID.randomUUID().toString());
    }

    ResponseEntity<JsonNode> check(UUID product, long priceMinor, UUID priceList, String permissions) {
        return check(product, priceMinor, priceList, null, null, permissions);
    }

    /** The live check with a buyer and a sale date too (issue #1073); either may be null. */
    ResponseEntity<JsonNode> check(
            UUID product, long priceMinor, UUID priceList, UUID customer, String saleDate, String permissions) {
        ResponseEntity<JsonNode> r = checkRaw(product, priceMinor, priceList, customer, saleDate, permissions);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r;
    }

    ResponseEntity<JsonNode> checkRaw(
            UUID product, long priceMinor, UUID priceList, UUID customer, String saleDate, String permissions) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("product_id", product);
        body.put("qty", "1");
        body.put("price_minor", priceMinor);
        if (priceList != null) {
            body.put("price_list_id", priceList);
        }
        if (customer != null) {
            body.put("customer_id", customer);
        }
        if (saleDate != null) {
            body.put("sale_date", saleDate);
        }
        return api.post("/sales/price-floor-check", body, permissions);
    }

    /** A buyer whose own price list is this one. */
    UUID buyerOn(String name, UUID priceList) {
        UUID id = RetailTestSupport.id(api.post("/customers", Map.of("name", name), ADMIN));
        int version = -1;
        for (JsonNode c : api.get("/customers", ADMIN).getBody().get("items")) {
            if (c.get("id").asString().equals(id.toString())) {
                version = c.get("version").asInt();
            }
        }
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PUT,
                "/customers/" + id + "/pricing",
                Map.of("price_list_id", priceList),
                MANAGER,
                "*",
                Map.of("If-Match", String.valueOf(version)));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return id;
    }

    /**
     * When an offline sale was made: two hours ago, but never before today's start in Africa/Kampala. A list price added
     * now is valid from today, so an offline sale dated yesterday (two hours ago, just after midnight) would not be priced
     * from the list. Worked out from the pinned clock the server uses (issue #1089), never the wall clock. At the pinned
     * 21:30 UTC the start-of-day bound always applies: without it {@code theOfflineClashOnAListUsesTheListSet} and
     * {@code aListSetAppliesOnlyToLinesPricedFromTheList} fail, which is how they failed in CI between 21:00 and 23:00 UTC.
     */
    static Instant earlierToday() {
        Instant twoHoursAgo = NOW.minus(Duration.ofHours(2));
        Instant startOfToday =
                LocalDate.ofInstant(NOW, KAMPALA).atStartOfDay(KAMPALA).toInstant();
        return twoHoursAgo.isBefore(startOfToday) ? startOfToday : twoHoursAgo;
    }

    static boolean ok(ResponseEntity<JsonNode> r) {
        return r.getBody().get("ok").asBoolean();
    }

    Map<String, Boolean> flags(UUID priceList) {
        Map<String, Boolean> flags = new HashMap<>();
        for (JsonNode i : api.get("/price-lists/" + priceList + "/items", MANAGER)
                .getBody()
                .get("items")) {
            flags.put(i.get("product_id").asString(), i.get("below_cost").asBoolean());
        }
        return flags;
    }

    // ---- precedence, caller by caller --------------------------------------------------------

    /** FR-RET-04, issue #1064: walk-in, a category's set beats the general bands; on a list, the list's set beats both. */
    @Test
    void theSaleRuleUsesTheListSetThenTheCategorySetThenTheGeneralBands() {
        standardSets();
        UUID drill = item("BS-DRILL", tools, 5_000);
        UUID cable = item("BS-CABLE", cables, 5_000);

        // Walk-in: the general bands for a tool (floor 5,500), the Cables set for a cable (floor 5,300).
        assertThat(sell(drill, 5_499L, null, OWNER).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sell(drill, 5_500L, null, OWNER).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(sell(cable, 5_299L, null, OWNER).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sell(cable, 5_300L, null, OWNER).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // On the wholesale list every line uses the Wholesale set (floor 5,100), the tool and the cable alike.
        UUID cableLow = item("BS-CABLE-LOW", cables, 5_000);
        listPrice(drill, 5_100);
        listPrice(cable, 5_100);
        listPrice(cableLow, 5_099);
        assertThat(sell(drill, null, wholesale, SELLER).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(sell(cable, null, wholesale, SELLER).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> low = sell(cableLow, null, wholesale, SELLER);
        assertThat(low.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(low.getBody().get("code").asString()).isEqualTo("price_below_cost");
    }

    @Test
    void theLiveCheckResolvesTheSameSetAndNamesTheLowestPriceOnlyToACostReader() {
        standardSets();
        UUID drill = item("BS-LIVE-DRILL", tools, 5_000);
        UUID cable = item("BS-LIVE-CABLE", cables, 5_000);

        assertThat(ok(check(drill, 5_499, null, SELLER))).isFalse();
        assertThat(ok(check(drill, 5_500, null, SELLER))).isTrue();
        assertThat(ok(check(cable, 5_299, null, SELLER))).isFalse();
        assertThat(ok(check(cable, 5_300, null, SELLER))).isTrue();
        listPrice(drill, 5_100);
        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isTrue();
        assertThat(ok(check(drill, 5_099, wholesale, SELLER))).isFalse();

        // A seller is told which rule applied, never a figure; a cost reader is told the lowest price allowed.
        JsonNode seller = check(cable, 5_000, null, SELLER).getBody();
        assertThat(seller.get("rule").asString()).isEqualTo("minimum_profit");
        assertThat(seller.has("lowest_price_minor")).isFalse();
        assertThat(seller.toString()).doesNotContain("5300").doesNotContain("5000");
        JsonNode owner = check(cable, 5_000, null, ADMIN).getBody();
        assertThat(owner.get("rule").asString()).isEqualTo("minimum_profit");
        assertThat(owner.get("lowest_price_minor").asLong()).isEqualTo(5_300);
        // A price that clears the floor names nothing, whoever asks.
        assertThat(check(cable, 5_300, null, ADMIN).getBody().has("lowest_price_minor"))
                .isFalse();
    }

    /**
     * FR-RET-04, issue #1073: the live check passes over a list the sale would refuse. A seller without
     * retail.pricelist.use is checked against the item's own set (the general 500, floor 5,500), as the sale refuses
     * that list from them; with the buyer whose own list it is, the list's set applies (floor 5,100), as on the sale.
     */
    @Test
    void theLiveCheckPassesOverAListTheCallerMayNotUseUnlessItIsTheBuyersOwn() {
        standardSets();
        UUID drill = item("BS-USE-DRILL", tools, 5_000);
        listPrice(drill, 5_100);
        UUID buyer = buyerOn("Test Buyer 01", wholesale);
        String plainSeller = RetailTestSupport.SALES;

        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isTrue();
        assertThat(ok(check(drill, 5_100, wholesale, plainSeller))).isFalse();
        assertThat(ok(check(drill, 5_500, wholesale, plainSeller))).isTrue();
        assertThat(ok(check(drill, 5_100, wholesale, buyer, null, plainSeller))).isTrue();
        // The sale agrees: from the buyer's own list the seller may sell at 5,100.
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("payment_method", "cash");
        body.put("customer_id", buyer);
        body.put("lines", List.of(Map.of("product_id", drill, "qty", "1")));
        assertThat(api.postKeyed(
                                "/sales",
                                body,
                                plainSeller,
                                "*",
                                UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
    }

    /**
     * FR-RET-04, issue #1073: the live check prices a line on the day it is priced at, as Edit this sale reprices at
     * the sale's own date. A list price that was in force only in the past applies on that day and not today.
     */
    @Test
    void theLiveCheckPricesTheListOnTheSaleDate() {
        standardSets();
        UUID drill = item("BS-DATE-DRILL", tools, 5_000);
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_price_list_items (id, tenant_id, price_list_id, product_id, unit_id, min_qty,
                            price_minor, valid_from, valid_to)
                        VALUES (gen_random_uuid(), ?, ?, ?, ?, 0, 5100, DATE '2020-01-01', DATE '2020-12-31')
                        """)
                .params(t.tenantId(), wholesale, drill, unitOf.get(drill))
                .update();

        assertThat(ok(check(drill, 5_100, wholesale, null, "2020-06-01", SELLER)))
                .isTrue();
        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isFalse();
        ResponseEntity<JsonNode> future = checkRaw(drill, 5_100, wholesale, null, "2999-01-01", SELLER);
        assertThat(future.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(future.getBody().toString()).contains("sale_date");
    }

    /** #1087 review: an unknown buyer is a 422 unknown_customer, as resolve answers it, never checked as no buyer. */
    @Test
    void theLiveCheckRefusesAnUnknownCustomerAsResolveDoes() {
        standardSets();
        UUID drill = item("BS-NOBUYER-DRILL", tools, 5_000);
        UUID nobody = UUID.randomUUID();
        ResponseEntity<JsonNode> check = checkRaw(drill, 5_100, null, nobody, null, SELLER);
        assertThat(check.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(check.getBody().toString()).contains("customer_id").contains("unknown_customer");
        Map<String, Object> resolve = new LinkedHashMap<>();
        resolve.put("branch_id", t.headOffice());
        resolve.put("customer_id", nobody);
        resolve.put("lines", List.of(Map.of("product_id", drill, "qty", "1")));
        ResponseEntity<JsonNode> resolved = api.post("/prices/resolve", resolve, MANAGER);
        assertThat(resolved.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(resolved.getBody().toString()).contains("unknown_customer");
    }

    @Test
    void thePriceListFlagUsesTheListSet() {
        standardSets();
        UUID drill = item("BS-FLAG-DRILL", tools, 5_000);
        UUID cable = item("BS-FLAG-CABLE", cables, 5_000);
        listPrice(drill, 5_100);
        listPrice(cable, 5_099);

        Map<String, Boolean> flags = new HashMap<>();
        for (JsonNode i : api.get("/price-lists/" + wholesale + "/items", MANAGER)
                .getBody()
                .get("items")) {
            flags.put(i.get("product_id").asString(), i.get("below_cost").asBoolean());
        }
        // The drill would be below the general 5,500, but its list's set asks only 5,100.
        assertThat(flags).containsEntry(drill.toString(), false).containsEntry(cable.toString(), true);
    }

    /**
     * FR-RET-04, issue #1077: the badge on a list's price names the floor a sale from that list would use. Cost 95,000
     * priced at 94,999: on a list whose set asks 3,000 the row names 98,000; on a list with no set it names the cost, and
     * never the general 10,000 on top of it (issue #1787).
     */
    @Test
    void thePriceListBadgeNamesTheFloorOfTheListSetElseTheCost() {
        UUID plain = list("Test Retail");
        ResponseEntity<JsonNode> saved = save(
                List.of(band(0, 10_000)),
                List.of(set(null, "Wholesale", List.of(band(0, 3_000)), List.of(), List.of(wholesale))),
                read().getHeaders().getETag());
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.OK);
        UUID product = item("BS-BADGE", tools, 95_000);
        UUID atCost = item("BS-BADGE-AT", tools, 95_000);
        listPrice(wholesale, product, 94_999);
        listPrice(plain, product, 94_999);
        UUID other = list("Test Trade");
        listPrice(other, atCost, 95_000);
        assertThat(flags(other)).containsEntry(atCost.toString(), false);

        JsonNode inSet = api.get("/price-lists/" + wholesale + "/items", MANAGER)
                .getBody()
                .get("items")
                .get(0);
        assertThat(inSet.get("below_cost").asBoolean()).isTrue();
        assertThat(inSet.get("lowest_price_minor").asLong()).isEqualTo(98_000);

        JsonNode bare = api.get("/price-lists/" + plain + "/items", MANAGER)
                .getBody()
                .get("items")
                .get(0);
        assertThat(bare.get("below_cost").asBoolean()).isTrue();
        assertThat(bare.get("lowest_price_minor").asLong()).isEqualTo(95_000);
        // The figure tells the cost, so a caller who may not see profit never sees it.
        JsonNode seller = api.get("/price-lists/" + plain + "/items", "retail.pricelist.manage")
                .getBody()
                .get("items")
                .get(0);
        assertThat(seller.has("lowest_price_minor")).isFalse();
        assertThat(seller.has("below_cost")).isFalse();
    }

    @Test
    void theOfflineClashUsesTheCategorySetAndSaysMinimumProfit() {
        standardSets();
        UUID cable = item("BS-OFF-CABLE", cables, 5_000);
        Instant at = earlierToday();

        ResponseEntity<JsonNode> low = api.postKeyed(
                "/sales",
                offline(cable, 5_200, at),
                RetailTestSupport.SALES,
                "*",
                UUID.randomUUID().toString());
        assertThat(low.getStatusCode()).as("%s", low.getBody()).isEqualTo(HttpStatus.CREATED);
        List<String> messages = new ArrayList<>();
        low.getBody().get("device").get("clashes").forEach(c -> {
            if (c.get("kind").asString().equals("below_cost")) {
                messages.add(c.get("words").asString());
            }
        });
        assertThat(messages).hasSize(1);
        assertThat(messages.get(0)).contains("below the minimum profit set by the owner");

        ResponseEntity<JsonNode> fine = api.postKeyed(
                "/sales",
                offline(cable, 5_300, at),
                RetailTestSupport.SALES,
                "*",
                UUID.randomUUID().toString());
        List<String> kinds = new ArrayList<>();
        fine.getBody()
                .get("device")
                .get("clashes")
                .forEach(c -> kinds.add(c.get("kind").asString()));
        assertThat(kinds).doesNotContain("below_cost");
    }

    Map<String, Object> offline(UUID product, long priceMinor, Instant at) {
        return offline(product, priceMinor, null, at);
    }

    Map<String, Object> offline(UUID product, long priceMinor, UUID priceList, Instant at) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        if (priceList != null) {
            body.put("price_list_id", priceList);
        }
        body.put("payment_method", "cash");
        body.put("lines", List.of(Map.of("product_id", product, "qty", "1", "unit_price_minor", priceMinor)));
        body.put("client_sale_id", UUID.randomUUID());
        body.put("occurred_at", at.toString());
        body.put("recorded_offline", true);
        body.put("prices_as_of", at.minus(Duration.ofHours(1)).toString());
        return body;
    }

    static List<String> belowCostClashes(ResponseEntity<JsonNode> r) {
        List<String> words = new ArrayList<>();
        r.getBody().get("device").get("clashes").forEach(c -> {
            if (c.get("kind").asString().equals("below_cost")) {
                words.add(c.get("words").asString());
            }
        });
        return words;
    }

    /**
     * Issue #1787: the prices of a list with no set of its own are the owner's decision, so neither the category's set (floor
     * 5,300) nor the general bands (5,500) judge them, only the cost: for the sale, the live check and the price list flag.
     */
    @Test
    void aListWithNoSetIsHeldToTheCostAndToNoBand() {
        standardSets();
        UUID plain = list("Test Plain");
        UUID cable = item("BS-FALL-CABLE", cables, 5_000);
        UUID cableLow = item("BS-FALL-CABLE-LOW", cables, 5_000);
        UUID drill = item("BS-FALL-DRILL", tools, 5_000);
        listPrice(plain, cable, 5_000);
        listPrice(plain, cableLow, 4_999);
        listPrice(plain, drill, 5_100);

        // The sale.
        assertThat(sell(cable, null, plain, SELLER).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> low = sell(cableLow, null, plain, SELLER);
        assertThat(low.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(low.getBody().get("code").asString()).isEqualTo("price_below_cost");
        assertThat(sell(drill, null, plain, SELLER).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // The live check.
        assertThat(ok(check(cable, 5_000, plain, SELLER))).isTrue();
        assertThat(ok(check(drill, 5_100, plain, SELLER))).isTrue();
        JsonNode owner =
                check(drill, 4_999, plain, ADMIN + ",retail.pricelist.use").getBody();
        assertThat(owner.get("ok").asBoolean()).isFalse();
        assertThat(owner.get("rule").asString()).isEqualTo("at_cost");
        assertThat(owner.get("lowest_price_minor").asLong()).isEqualTo(5_000);

        // The price list flag.
        assertThat(flags(plain))
                .containsEntry(cable.toString(), false)
                .containsEntry(cableLow.toString(), true)
                .containsEntry(drill.toString(), false);
    }

    /** Review of #1067: offline on the wholesale list, the list's set (5,100) wins over the cable's category (5,300). */
    @Test
    void theOfflineClashOnAListUsesTheListSet() {
        standardSets();
        UUID cable = item("BS-OFF-LIST-CABLE", cables, 5_000);
        UUID cableLow = item("BS-OFF-LIST-LOW", cables, 5_000);
        listPrice(cable, 5_200);
        listPrice(cableLow, 5_099);
        Instant at = earlierToday();

        ResponseEntity<JsonNode> fine = api.postKeyed(
                "/sales",
                offline(cable, 5_200, wholesale, at),
                SELLER,
                "*",
                UUID.randomUUID().toString());
        assertThat(fine.getStatusCode()).as("%s", fine.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(belowCostClashes(fine)).isEmpty();

        ResponseEntity<JsonNode> low = api.postKeyed(
                "/sales",
                offline(cableLow, 5_099, wholesale, at),
                SELLER,
                "*",
                UUID.randomUUID().toString());
        assertThat(low.getStatusCode()).as("%s", low.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(belowCostClashes(low))
                .singleElement()
                .asString()
                .contains("below the minimum profit set by the owner");
    }

    /**
     * Review of #1067: a pack of 12 cables (Cables set, floor 5,300 a piece) floors at 63,600 a pack. A cost reader is
     * refused and told that figure, the stated price is accepted and one less is refused.
     */
    @Test
    void aPackLineNamesItsLowestPriceAndThatPriceIsAccepted() {
        standardSets();
        UUID cable = item("BS-PACK-CABLE", cables, 5_000);
        api.stockUp(t.headOffice(), cable, "40");
        capability("units", true);
        UUID dozen = api.unit("dozen-bs");
        assertThat(api.post("/products/" + cable + "/units", Map.of("unit_id", dozen, "factor", "12"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);

        ResponseEntity<JsonNode> refused = sellPack(cable, dozen, 50_000);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        String detail = refused.getBody().get("detail").asString();
        assertThat(detail).isEqualTo("The selling price on line 1 is too low. The lowest price allowed is UGX 63,600.");

        assertThat(sellPack(cable, dozen, 63_599).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sellPack(cable, dozen, 63_600).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // The live check names the same figure to a cost reader.
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("product_id", cable);
        body.put("unit_id", dozen);
        body.put("qty", "1");
        body.put("price_minor", 50_000);
        JsonNode live = api.post("/sales/price-floor-check", body, ADMIN).getBody();
        assertThat(live.get("ok").asBoolean()).isFalse();
        assertThat(live.get("lowest_price_minor").asLong()).isEqualTo(63_600);
    }

    /**
     * FR-RET-04, issue #1081: a list's pack price is judged and named at the ceiling of factor times the floor per
     * piece. Cost 1,000 with a minimum of 1, in general and on the list, floors at 1,001 a piece; a pack of 1.2 at 1,201.2. Rounded half up
     * that would be 1,201, yet a sale of 3 packs at 1,201 (line 3,603) is under the floor of its 3.6 pieces (3,604) and
     * refused; so 1,201 carries the badge naming 1,202, and 3 packs at 1,202 are accepted.
     */
    @Test
    void aListPackPriceIsNamedAtTheCeilingThatEveryQuantityOfPacksAccepts() {
        UUID priced = list("Test Pack Prices");
        ResponseEntity<JsonNode> saved = save(
                List.of(band(0, 1)),
                List.of(set(null, "Test Packs", List.of(band(0, 1)), List.of(), List.of(priced))),
                read().getHeaders().getETag());
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.OK);
        UUID cable = item("BS-PACK-ROUND", tools, 1_000);
        capability("units", true);
        UUID pack = api.unit("pack-1-2-bs");
        assertThat(api.post("/products/" + cable + "/units", Map.of("unit_id", pack, "factor", "1.2"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        Map<String, Object> price = new LinkedHashMap<>();
        price.put("product_id", cable);
        price.put("unit_id", pack);
        price.put("price_minor", 1_201);
        ResponseEntity<JsonNode> listed = api.post("/price-lists/" + priced + "/items", price, MANAGER);
        assertThat(listed.getStatusCode()).as("%s", listed.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode row = api.get("/price-lists/" + priced + "/items", MANAGER)
                .getBody()
                .get("items")
                .get(0);
        assertThat(row.get("below_cost").asBoolean()).isTrue();
        assertThat(row.get("lowest_price_minor").asLong()).isEqualTo(1_202);

        assertThat(sellPack(cable, pack, "3", 1_201).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sellPack(cable, pack, "3", 1_202).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    /**
     * Review of #1086 (N5) and issue #1787: cost 1,001 and a pack of 1.5 cost 1,501.5, rounded half up to 1,502 as the
     * sale's line cost is. A list may price the pack at that, not at 1,501; with no band a price typed off any list must be
     * above it, so one pack at 1,502 is refused there and one at 1,503 is accepted.
     */
    @Test
    void withNoBandAListPackPriceMayBeTheRoundedCostAndAnyOtherPriceMustBeAboveIt() {
        TestDatabase.owner()
                .sql("DELETE FROM retail_profit_bands WHERE tenant_id = ?")
                .param(t.tenantId())
                .update();
        UUID plain = list("Test Pack Cost");
        UUID cable = item("BS-PACK-HALF", tools, 1_001);
        capability("units", true);
        UUID pack = api.unit("pack-1-5-bs");
        assertThat(api.post("/products/" + cable + "/units", Map.of("unit_id", pack, "factor", "1.5"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        Map<String, Object> price = new LinkedHashMap<>();
        price.put("product_id", cable);
        price.put("unit_id", pack);
        price.put("price_minor", 1_501);
        ResponseEntity<JsonNode> listed = api.post("/price-lists/" + plain + "/items", price, MANAGER);
        assertThat(listed.getStatusCode()).as("%s", listed.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode row = api.get("/price-lists/" + plain + "/items", MANAGER)
                .getBody()
                .get("items")
                .get(0);
        assertThat(row.get("below_cost").asBoolean()).isTrue();
        assertThat(row.get("lowest_price_minor").asLong()).isEqualTo(1_502);
        UUID enough = list("Test Pack Cost 2");
        price.put("price_minor", 1_502);
        assertThat(api.post("/price-lists/" + enough + "/items", price, MANAGER).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(flags(enough)).containsEntry(cable.toString(), false);

        assertThat(sellPack(cable, pack, "1", 1_502).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sellPack(cable, pack, "1", 1_503).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    ResponseEntity<JsonNode> sellPack(UUID product, UUID unit, long priceMinor) {
        return sellPack(product, unit, "1", priceMinor);
    }

    ResponseEntity<JsonNode> sellPack(UUID product, UUID unit, String qty, long priceMinor) {
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", product);
        line.put("unit_id", unit);
        line.put("qty", qty);
        line.put("unit_price_minor", priceMinor);
        line.put("price_override_reason", "Agreed with the owner in a test");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("payment_method", "cash");
        body.put("lines", List.of(line));
        return api.postKeyed("/sales", body, OWNER, "*", UUID.randomUUID().toString());
    }

    /**
     * Review of #1067: a resolved set with no band at or below the cost (here emptied behind the service, as a
     * rollback could leave it) falls back to the general bands, never to "above cost".
     */
    @Test
    void aSetWithNoBandForTheCostFallsBackToTheGeneralBands() throws SQLException {
        standardSets();
        UUID cable = item("BS-EMPTY-CABLE", cables, 5_000);
        TestDatabase.owner()
                .sql("DELETE FROM retail_profit_bands WHERE tenant_id = ? AND band_set_id IS NOT NULL")
                .param(t.tenantId())
                .update();

        assertThat(ok(check(cable, 5_499, null, SELLER))).isFalse();
        assertThat(ok(check(cable, 5_500, null, SELLER))).isTrue();
        assertThat(check(cable, 5_001, null, ADMIN)
                        .getBody()
                        .get("lowest_price_minor")
                        .asLong())
                .isEqualTo(5_500);
        assertThat(sell(cable, 5_001L, null, OWNER).getBody().get("detail").asString())
                .isEqualTo("The selling price on line 1 is too low. The lowest price allowed is UGX 5,500.");
        // As the application, in this tenant: the owner of the tables reads the general bands of every tenant.
        try (Connection connection = TestDatabase.appDataSource().getConnection()) {
            JdbcClient app = JdbcClient.create(new SingleConnectionDataSource(connection, true));
            app.sql("SELECT set_config('app.tenant_id', ?, false)")
                    .param(t.tenantId().toString())
                    .query(String.class)
                    .single();
            assertThat(app.sql("SELECT bms_retail_profit_floor(5000::bigint, ?::uuid, ?::uuid)")
                            .params(cable, wholesale)
                            .query(Long.class)
                            .single())
                    .isEqualTo(5_500);
        }
    }

    /** Review of #1067: the live check passes over a list, as the sale does, when price lists are off. */
    @Test
    void theLiveCheckIgnoresTheListWhilePriceListsAreOff() {
        standardSets();
        UUID drill = item("BS-OFF-CAP-DRILL", tools, 5_000);
        listPrice(drill, 5_100);
        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isTrue();
        capability("price_lists", false);
        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isFalse();
        assertThat(ok(check(drill, 5_500, wholesale, SELLER))).isTrue();
    }

    /** Review of #1067: the live check passes over a list that is switched off, as the sale does. */
    @Test
    void theLiveCheckIgnoresAListThatIsSwitchedOff() {
        standardSets();
        UUID drill = item("BS-INACTIVE-DRILL", tools, 5_000);
        listPrice(drill, 5_100);
        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isTrue();
        ResponseEntity<JsonNode> off = api.call(
                HttpMethod.PATCH,
                "/price-lists/" + wholesale,
                Map.of("active", false),
                MANAGER,
                "*",
                Map.of(
                        "If-Match",
                        api.get("/price-lists/" + wholesale, MANAGER)
                                .getHeaders()
                                .getETag()));
        assertThat(off.getStatusCode()).as("%s", off.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isFalse();
        assertThat(ok(check(drill, 5_500, wholesale, SELLER))).isTrue();
    }

    // ---- the words of a refusal ------------------------------------------------------------

    @Test
    void aRefusalUnderABandNamesTheLowestPriceOnlyToACostReaderAndNeverTheBuyingPrice() {
        UUID drill = item("BS-WORDS", tools, 5_000);
        String owner = sell(drill, 5_000L, null, OWNER).getBody().get("detail").asString();
        assertThat(owner).isEqualTo("The selling price on line 1 is too low. The lowest price allowed is UGX 5,500.");

        String seller = sell(drill, 5_000L, null, TYPER).getBody().get("detail").asString();
        assertThat(seller).isEqualTo("The selling price on line 1 is below the minimum profit set by the owner.");
        assertThat(seller).doesNotContain("5,500").doesNotContain("5,000").doesNotContain("cost");
    }

    // ---- editing the sets --------------------------------------------------------------------

    @Test
    void setsAreSavedWithTheirAttachmentsUnderOneVersionAndAudited() {
        standardSets();
        JsonNode saved = read().getBody();
        assertThat(saved.get("version").asInt()).isEqualTo(2);
        assertThat(saved.get("bands")).hasSize(1);
        JsonNode sets = saved.get("sets");
        assertThat(sets).hasSize(2);
        assertThat(sets.get(0).get("name").asString()).isEqualTo("Cables");
        assertThat(sets.get(0).get("category_ids").get(0).asString()).isEqualTo(cables.toString());
        assertThat(sets.get(1).get("price_list_ids").get(0).asString()).isEqualTo(wholesale.toString());
        assertThat(TestDatabase.owner()
                        .sql(
                                "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'retail.profit_bands.changed'")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(1);

        // An older screen that sends only the general bands leaves the sets alone.
        String etag = read().getHeaders().getETag();
        assertThat(save(null, etag).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(read().getBody().get("sets")).hasSize(2);

        // A rename keeps the set and its attachments; removing a set drops its attachments, and a cable is general
        // again.
        UUID cable = item("BS-EDIT-CABLE", cables, 5_000);
        String cablesId = sets.get(0).get("id").asString();
        ResponseEntity<JsonNode> renamed = save(
                List.of(set(cablesId, "Cable and wire", List.of(band(0, 300)), List.of(cables), List.of())),
                read().getHeaders().getETag());
        assertThat(renamed.getStatusCode()).as("%s", renamed.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(renamed.getBody().get("sets")).hasSize(1);
        assertThat(renamed.getBody().get("sets").get(0).get("id").asString()).isEqualTo(cablesId);
        assertThat(ok(check(cable, 5_300, null, ADMIN))).isTrue();

        assertThat(save(List.of(), read().getHeaders().getETag()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(ok(check(cable, 5_300, null, ADMIN))).isFalse();
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_profit_band_set_categories WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
    }

    /** Review of #1067: the audit's "after" holds the general bands as saved, ordered by cost, whatever order was sent. */
    @Test
    void theAuditHoldsTheBandsInCostOrder() {
        ResponseEntity<JsonNode> r = save(
                List.of(band(5_001, 2_000), band(0, 500)),
                List.of(),
                read().getHeaders().getETag());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        List<Long> from = TestDatabase.owner()
                .sql("""
                        SELECT coalesce(b ->> 'from_cost_minor', b ->> 'fromCostMinor')::bigint
                          FROM audit_log a, jsonb_array_elements(a.data -> 'after' -> 'bands') WITH ORDINALITY AS x(b, n)
                         WHERE a.tenant_id = ? AND a.action = 'retail.profit_bands.changed'
                         ORDER BY x.n
                        """)
                .param(t.tenantId())
                .query(Long.class)
                .list();
        assertThat(from).containsExactly(0L, 5_001L);
    }

    /** Review of #1067: a save replaces only this business's sets; another business's sets are untouched. */
    @Test
    void aSaveLeavesAnotherBusinessesSetsAlone() {
        TestDatabase.Fixture other = TestDatabase.tenant("retail-band-sets-other", false, true);
        RetailTestSupport otherApi = new RetailTestSupport(http, other);
        UUID otherCategory = otherApi.category("Test Other Cables");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("bands", List.of(band(0, 500)));
        body.put("sets", List.of(set(null, "Cables", List.of(band(0, 300)), List.of(otherCategory), List.of())));
        String etag = otherApi.get("/settings/profit-bands", ADMIN).getHeaders().getETag();
        assertThat(otherApi.call(HttpMethod.PUT, "/settings/profit-bands", body, ADMIN, "*", Map.of("If-Match", etag))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);

        standardSets();
        assertThat(save(List.of(), read().getHeaders().getETag()).getStatusCode())
                .isEqualTo(HttpStatus.OK);

        long otherBands = TestDatabase.owner()
                .sql("SELECT count(*) FROM retail_profit_bands WHERE tenant_id = ? AND band_set_id IS NOT NULL")
                .param(other.tenantId())
                .query(Long.class)
                .single();
        long otherAttached = TestDatabase.owner()
                .sql("SELECT count(*) FROM retail_profit_band_set_categories WHERE tenant_id = ?")
                .param(other.tenantId())
                .query(Long.class)
                .single();
        assertThat(otherBands).isEqualTo(1);
        assertThat(otherAttached).isEqualTo(1);
    }

    @Test
    void aStaleVersionIsAConflict() {
        String etag = read().getHeaders().getETag();
        standardSets();
        assertThat(save(List.of(), etag).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(read().getBody().get("sets")).hasSize(2);
    }

    @Test
    void badSetsAreRefusedAndNothingIsSaved() {
        String etag = read().getHeaders().getETag();
        Map<String, List<Map<String, Object>>> cases = new LinkedHashMap<>();
        cases.put(
                "profit_band_set_name_taken", List.of(set(null, "general", List.of(band(0, 1)), List.of(), List.of())));
        cases.put(
                "profit_band_set_name_taken#2",
                List.of(
                        set(null, "Cables", List.of(band(0, 1)), List.of(), List.of()),
                        set(null, " cables ", List.of(band(0, 1)), List.of(), List.of())));
        cases.put(
                "profit_band_set_category_twice",
                List.of(
                        set(null, "One", List.of(band(0, 1)), List.of(cables), List.of()),
                        set(null, "Two", List.of(band(0, 1)), List.of(cables), List.of())));
        cases.put(
                "profit_band_set_price_list_twice",
                List.of(
                        set(null, "One", List.of(band(0, 1)), List.of(), List.of(wholesale)),
                        set(null, "Two", List.of(band(0, 1)), List.of(), List.of(wholesale))));
        cases.put("profit_bands_gap", List.of(set(null, "Empty", List.of(), List.of(), List.of())));
        cases.put("profit_bands_gap#2", List.of(set(null, "Late", List.of(band(10, 1)), List.of(), List.of())));
        cases.put(
                "profit_bands_overlap",
                List.of(set(null, "Twice", List.of(band(0, 1), band(0, 2)), List.of(), List.of())));
        cases.put(
                "unknown_category",
                List.of(set(null, "Ghost", List.of(band(0, 1)), List.of(UUID.randomUUID()), List.of())));
        cases.put(
                "profit_band_set_unknown",
                List.of(set(UUID.randomUUID().toString(), "Gone", List.of(band(0, 1)), List.of(), List.of())));
        for (Map.Entry<String, List<Map<String, Object>>> c : cases.entrySet()) {
            ResponseEntity<JsonNode> r = save(c.getValue(), etag);
            assertThat(r.getStatusCode()).as(c.getKey()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(r.getBody().get("code").asString())
                    .as(c.getKey())
                    .isEqualTo(c.getKey().replaceAll("#.*", ""));
        }
        JsonNode after = read().getBody();
        assertThat(after.get("sets")).isEmpty();
        assertThat(after.get("version").asInt()).isEqualTo(1);
    }

    @Test
    void theSetsNeedThePermissionToEditPrices() {
        assertThat(api.get("/settings/profit-bands", RetailTestSupport.SALES).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    /**
     * The decision of 12 Dec 2026 on #1067: a price list's set applies only to a line priced from that list. In one sale
     * on the Wholesale list, an item with a Wholesale price is held to the Wholesale floor (5,100), and a cable with no
     * Wholesale price takes its own selling price and is held to its category's floor (Cables, 5,300). The same for the
     * live check and the offline clash; the price list flag only ever judges items on the list, by the list's set.
     */
    @Test
    void aListSetAppliesOnlyToLinesPricedFromTheList() {
        standardSets();
        UUID drill = item("BS-MIX-DRILL", tools, 5_000);
        UUID cableLow = item("BS-MIX-CABLE-LOW", cables, 5_000, 5_200);
        UUID cableOk = item("BS-MIX-CABLE-OK", cables, 5_000, 5_300);
        listPrice(drill, 5_100);

        // The sale: the drill at its list price passes, the cable at its own 5,200 is under the Cables floor.
        ResponseEntity<JsonNode> mixed = sellLines(List.of(drill, cableLow), wholesale, SELLER);
        assertThat(mixed.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(mixed.getBody().get("code").asString()).isEqualTo("price_below_cost");
        assertThat(mixed.getBody().get("detail").asString()).contains("line 2");
        ResponseEntity<JsonNode> fine = sellLines(List.of(drill, cableOk), wholesale, SELLER);
        assertThat(fine.getStatusCode()).as("%s", fine.getBody()).isEqualTo(HttpStatus.CREATED);

        // The live check.
        assertThat(ok(check(drill, 5_100, wholesale, SELLER))).isTrue();
        assertThat(ok(check(cableLow, 5_200, wholesale, SELLER))).isFalse();
        assertThat(ok(check(cableLow, 5_300, wholesale, SELLER))).isTrue();

        // The offline clash: the drill on its list price raises none, the cable at its own price does.
        Instant at = earlierToday();
        ResponseEntity<JsonNode> onList = api.postKeyed(
                "/sales",
                offline(drill, 5_100, wholesale, at),
                SELLER,
                "*",
                UUID.randomUUID().toString());
        assertThat(onList.getStatusCode()).as("%s", onList.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(belowCostClashes(onList)).isEmpty();
        ResponseEntity<JsonNode> offList = api.postKeyed(
                "/sales",
                offline(cableLow, 5_200, wholesale, at),
                SELLER,
                "*",
                UUID.randomUUID().toString());
        assertThat(offList.getStatusCode()).as("%s", offList.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(belowCostClashes(offList)).hasSize(1);

        // The price list flag: the drill is on the list and clears its set; the cable is not on it to be judged.
        Map<String, Boolean> flags = new HashMap<>();
        for (JsonNode i : api.get("/price-lists/" + wholesale + "/items", MANAGER)
                .getBody()
                .get("items")) {
            flags.put(i.get("product_id").asString(), i.get("below_cost").asBoolean());
        }
        assertThat(flags).containsEntry(drill.toString(), false).doesNotContainKey(cableLow.toString());
    }

    ResponseEntity<JsonNode> sellLines(List<UUID> products, UUID priceList, String permissions) {
        List<Map<String, Object>> lines = new ArrayList<>();
        for (UUID p : products) {
            lines.add(Map.of("product_id", p, "qty", "1"));
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("payment_method", "cash");
        body.put("price_list_id", priceList);
        body.put("lines", lines);
        return api.postKeyed("/sales", body, permissions, "*", UUID.randomUUID().toString());
    }

    // ---- Wholesale prices while they are typed (issue #1628) -------------------------------

    ResponseEntity<JsonNode> typed(String perms, Map<String, Object> item, Object... prices) {
        Map<String, Object> body = new LinkedHashMap<>(item);
        body.put("prices", List.of(prices));
        return api.post("/wholesale-prices/check", body, perms);
    }

    static JsonNode first(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody().get("prices").get(0);
    }

    @Test
    void aTypedWholesalePriceIsJudgedByTheListSetElseByTheCostAlone() {
        standardSets();
        UUID plain = list("Test Plain");
        UUID drill = item("BS-TYPED-DRILL", tools, 5_000);
        UUID cable = item("BS-TYPED-CABLE", cables, 5_000);
        // The list with a set of its own asks 100; every other list, and the one still to be made, asks the cost:
        // neither the
        // category's 300 nor the general 500. The same for an item there is and for one still to be saved.
        Map<Map<String, Object>, Long> lowest = Map.of(
                Map.of("product_id", drill, "price_list_id", wholesale), 5_100L,
                Map.of("category_id", tools, "cost_minor", 5_000, "price_list_id", wholesale), 5_100L,
                Map.of("product_id", cable, "price_list_id", plain), 5_000L,
                Map.of("product_id", drill, "price_list_id", plain), 5_000L,
                Map.of("product_id", cable), 5_000L,
                Map.of("category_id", cables, "cost_minor", 5_000), 5_000L,
                Map.of("cost_minor", 5_000), 5_000L);
        lowest.forEach((item, floor) -> {
            JsonNode said = first(typed(MANAGER, item, Map.of("price_minor", floor - 1)));
            assertThat(said.get("ok").asBoolean()).as("%s", item).isFalse();
            assertThat(said.get("rule").asString()).isEqualTo(floor == 5_000 ? "at_cost" : "minimum_profit");
            assertThat(said.get("lowest_price_minor").asLong()).as("%s", item).isEqualTo(floor);
            JsonNode enough = first(typed(MANAGER, item, Map.of("price_minor", floor)));
            assertThat(enough.get("ok").asBoolean()).as("%s", item).isTrue();
            assertThat(enough.has("lowest_price_minor")).isFalse();
        });
        // Nothing is saved, and the price once saved carries the same mark.
        assertThat(api.get("/price-lists/" + plain + "/items", MANAGER)
                        .getBody()
                        .get("items"))
                .isEmpty();
        listPrice(plain, cable, 4_999);
        JsonNode row = api.get("/price-lists/" + plain + "/items", MANAGER)
                .getBody()
                .get("items")
                .get(0);
        assertThat(row.get("below_cost").asBoolean()).isTrue();
        assertThat(row.get("lowest_price_minor").asLong()).isEqualTo(5_000);
    }

    @Test
    void aTypedPackPriceIsJudgedAtTheCeilingOfTheCostOfItsPieces() {
        // The same with the general bands and with none: they never judge a price in a list.
        for (boolean bands : new boolean[] {true, false}) {
            if (!bands) {
                TestDatabase.owner()
                        .sql("DELETE FROM retail_profit_bands WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .update();
            }
            JsonNode even = typed(
                            MANAGER,
                            Map.of("cost_minor", 1_000),
                            Map.of("price_minor", 1_199, "factor", "1.2"),
                            Map.of("price_minor", 1_200, "factor", "1.2"))
                    .getBody()
                    .get("prices");
            assertThat(even.get(0).get("ok").asBoolean()).isFalse();
            assertThat(even.get(0).get("rule").asString()).isEqualTo("at_cost");
            assertThat(even.get(0).get("lowest_price_minor").asLong()).isEqualTo(1_200);
            assertThat(even.get(1).get("ok").asBoolean()).isTrue();
            JsonNode half = typed(
                            MANAGER,
                            Map.of("cost_minor", 1_001),
                            Map.of("price_minor", 1_501, "factor", "1.5"),
                            Map.of("price_minor", 1_502, "factor", "1.5"))
                    .getBody()
                    .get("prices");
            assertThat(half.get(0).get("ok").asBoolean()).isFalse();
            assertThat(half.get(0).get("lowest_price_minor").asLong()).isEqualTo(1_502);
            assertThat(half.get(1).get("ok").asBoolean()).isTrue();
        }
    }

    /** With a cost of one's own choosing the minimum profit could be read off the answers, and from it any item's cost. */
    @Test
    void whoMayNotReadCostIsToldYesOrNoOnlyAndCannotSendACostOfTheirOwn() {
        String blind = "retail.pricelist.manage";
        UUID drill = item("BS-TYPED-BLIND", tools, 5_000);
        Map<String, Object> low = Map.of("price_minor", 4_999);
        JsonNode said = first(typed(blind, Map.of("product_id", drill), low));
        assertThat(said.get("ok").asBoolean()).isFalse();
        assertThat(said.has("lowest_price_minor")).isFalse();
        // With a cost of theirs nothing is said: neither by that cost nor by the one of before.
        for (Map<String, Object> item : List.<Map<String, Object>>of(
                Map.of("product_id", drill, "cost_minor", 1), Map.of("category_id", tools, "cost_minor", 1))) {
            ResponseEntity<JsonNode> silent = typed(blind, item, low);
            assertThat(silent.getStatusCode()).as("%s", silent.getBody()).isEqualTo(HttpStatus.OK);
            assertThat(silent.getBody().get("prices")).isEmpty();
        }
        assertThat(typed(ADMIN, Map.of("product_id", drill), low).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(typed(MANAGER, Map.of("product_id", UUID.randomUUID()), low).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        // The cost of the delivery being typed counts from whoever may see profit.
        assertThat(first(typed(MANAGER, Map.of("product_id", drill, "cost_minor", 4_000), low))
                        .get("ok")
                        .asBoolean())
                .isTrue();
    }

    @Test
    void aPackageTooLargeForTheCostIsTooLowAndTheOtherPricesKeepTheirAnswer() {
        Map<String, Object> huge = Map.of("price_minor", 1_000, "factor", "99999999999");
        // By its cost, and with a cost of nothing by its minimum profit alone.
        assertThat(save(
                                List.of(band(0, 500)),
                                List.of(set(
                                        null, "Wholesale", List.of(band(0, 1_000_000)), List.of(), List.of(wholesale))),
                                read().getHeaders().getETag())
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        for (long cost : List.of(5_000_000_000_000L, 0L)) {
            ResponseEntity<JsonNode> r = typed(
                    MANAGER,
                    Map.of("cost_minor", cost, "price_list_id", wholesale),
                    Map.of("price_minor", 2_000_000),
                    huge);
            // The first keeps its own answer (issue #1636); the lowest price of the other is no amount.
            assertThat(first(r).get("ok").asBoolean()).as("%s", r.getBody()).isEqualTo(cost == 0);
            JsonNode large = r.getBody().get("prices").get(1);
            assertThat(large.get("ok").asBoolean()).isFalse();
            assertThat(large.get("rule").asString()).isEqualTo("minimum_profit");
            assertThat(large.has("lowest_price_minor")).isFalse();
        }
    }

    /** One budget with the check on Sell, so asking both is no faster way to feel a cost out. */
    @Test
    void theCheckWhileTypingIsLimitedTogetherWithTheOneOnSell() {
        UUID drill = item("BS-TYPED-LIMIT", tools, 5_000);
        Map<String, Object> low = Map.of("price_minor", 5_499);
        for (int i = 0; i < PriceFloorCheckLimiter.PER_USER_PER_MINUTE; i++) {
            assertThat(checks.tryAcquire(api.userId())).isTrue();
        }
        ResponseEntity<JsonNode> over = typed(MANAGER, Map.of("product_id", drill), low);
        assertThat(over.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(over.getBody().get("code").asString()).isEqualTo("rate_limited");
        // Another person has their own.
        RetailTestSupport someoneElse = new RetailTestSupport(http, t);
        Map<String, Object> body = Map.of("product_id", drill, "prices", List.of(low));
        assertThat(someoneElse.post("/wholesale-prices/check", body, MANAGER).getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }
}
