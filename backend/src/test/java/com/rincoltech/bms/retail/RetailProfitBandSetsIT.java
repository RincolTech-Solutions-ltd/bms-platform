package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import java.time.Duration;
import java.time.Instant;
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
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Named minimum profit band sets (issue #1064, ADR-020 decision 5 as amended): a set attached to item categories and to
 * price lists, and the one resolution every caller shares, the price list's set, else the category's set, else the
 * general bands: the sale rule, the offline clash, the live check and the price list below_cost flag. Also the words of
 * a refusal: the lowest price allowed only to a caller who may read cost, never "above the buying price" under a band.
 * Every name and amount is fabricated.
 */
class RetailProfitBandSetsIT extends IntegrationTest {

    static final String SETTINGS = "core.settings.manage";
    static final String MANAGER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use";
    /** A seller on a price list who may not read cost. */
    static final String SELLER = RetailTestSupport.SALES + ",retail.pricelist.use";
    /** With price lists on, a typed price is an override: the owner and a seller who may type one, with a reason. */
    static final String OWNER = ADMIN + ",retail.price.override";

    static final String TYPER = RetailTestSupport.SALES + ",retail.price.override";

    @Autowired
    TestRestTemplate http;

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
        UUID unit = api.unit("u-" + code.toLowerCase());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("description", "Test Product " + code);
        body.put("category_id", category);
        body.put("unit_id", unit);
        body.put("cost_minor", costMinor);
        body.put("sell_minor", costMinor + 100_000);
        UUID id = RetailTestSupport.id(api.post("/products", body, ADMIN));
        api.stockUp(t.headOffice(), id, "20");
        unitOf.put(id, unit);
        return id;
    }

    void listPrice(UUID product, long priceMinor) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("product_id", product);
        body.put("unit_id", unitOf.get(product));
        body.put("price_minor", priceMinor);
        ResponseEntity<JsonNode> r = api.post("/price-lists/" + wholesale + "/items", body, MANAGER);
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
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("bands", List.of(band(0, 500)));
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
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("product_id", product);
        body.put("qty", "1");
        body.put("price_minor", priceMinor);
        if (priceList != null) {
            body.put("price_list_id", priceList);
        }
        ResponseEntity<JsonNode> r = api.post("/sales/price-floor-check", body, permissions);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r;
    }

    static boolean ok(ResponseEntity<JsonNode> r) {
        return r.getBody().get("ok").asBoolean();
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

    @Test
    void theOfflineClashUsesTheCategorySetAndSaysMinimumProfit() {
        standardSets();
        UUID cable = item("BS-OFF-CABLE", cables, 5_000);
        Instant at = Instant.now().minus(Duration.ofHours(2));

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
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("payment_method", "cash");
        body.put("lines", List.of(Map.of("product_id", product, "qty", "1", "unit_price_minor", priceMinor)));
        body.put("client_sale_id", UUID.randomUUID());
        body.put("occurred_at", at.toString());
        body.put("recorded_offline", true);
        body.put("prices_as_of", at.minus(Duration.ofHours(1)).toString());
        return body;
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
}
