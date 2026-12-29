package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import java.util.Arrays;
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
 * Minimum profit by cost band (issue #1022, ADR-020 decision 5 as amended, the owner's rule of 5 Dec 2026): the
 * owner's per business table of bands, the one floor function the sale rule, the live yes or no check and the price
 * list below_cost flag all read, and today's rule (strictly above cost) while a tenant has no bands. Every name and
 * amount is fabricated.
 */
class RetailProfitBandsIT extends IntegrationTest {

    static final String SETTINGS = "core.settings.manage";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID product;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-profit-bands", false, true);
        api = new RetailTestSupport(http, t);
        product = api.product("PB-ITEM", 5_000, 9_000);
        api.stockUp(t.headOffice(), product, "100");
        capability("units", true);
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

    static String code(ResponseEntity<JsonNode> r) {
        return r.getBody().get("code").asString();
    }

    void seedBand(long fromCostMinor, long minProfitMinor) {
        TestDatabase.owner()
                .sql("INSERT INTO retail_profit_bands (tenant_id, from_cost_minor, min_profit_minor) VALUES (?, ?, ?)")
                .params(t.tenantId(), fromCostMinor, minProfitMinor)
                .update();
    }

    /** A product of this cost per piece, stocked up, for a band edge test; the sell price is irrelevant. */
    UUID productAt(long costMinor) {
        UUID p = api.product("PB-" + costMinor, costMinor, costMinor + 1_000_000);
        api.stockUp(t.headOffice(), p, "10");
        return p;
    }

    ResponseEntity<JsonNode> sellAt(UUID productId, long unitPriceMinor, String permissions) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("payment_method", "cash");
        body.put("lines", List.of(Map.of("product_id", productId, "qty", "1", "unit_price_minor", unitPriceMinor)));
        return api.postKeyed("/sales", body, permissions, "*", UUID.randomUUID().toString());
    }

    ResponseEntity<JsonNode> check(UUID productId, UUID unitId, String qty, long priceMinor, String permissions) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("product_id", productId);
        if (unitId != null) {
            body.put("unit_id", unitId);
        }
        body.put("qty", qty);
        body.put("price_minor", priceMinor);
        return api.post("/sales/price-floor-check", body, permissions);
    }

    // ---- the band table itself ---------------------------------------------------------------

    @Test
    void anEmptyTableKeepsTodaysRule() {
        // Cost 5,000, no band: equal to cost refused, one above allowed, as before this feature existed.
        assertThat(code(sellAt(product, 5_000, ADMIN))).isEqualTo("price_below_cost");
        assertThat(sellAt(product, 5_001, ADMIN).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        ResponseEntity<JsonNode> ok = check(product, null, "1", 5_001, ADMIN);
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody().get("ok").asBoolean()).isTrue();
        assertThat(check(product, null, "1", 5_000, ADMIN).getBody().get("ok").asBoolean())
                .isFalse();
    }

    /** Every band edge of an invented table (issue #1022): 3,000/3,001 and 800,000/800,001. */
    @Test
    void everyBandEdgeIsAllowedAtTheFloorAndRefusedJustBelowIt() {
        seedBand(0, 300);
        seedBand(3_001, 1_100);
        seedBand(400_001, 33_000);
        seedBand(800_001, 44_000);

        // Cost 3,000 is in the 0 to 3,000 band: floor 3,300.
        UUID atEdge = productAt(3_000);
        assertThat(code(sellAt(atEdge, 3_299, ADMIN))).isEqualTo("price_below_cost");
        assertThat(sellAt(atEdge, 3_300, ADMIN).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // Cost 3,001 is the next band: floor 4,101.
        UUID justAbove = productAt(3_001);
        assertThat(code(sellAt(justAbove, 4_100, ADMIN))).isEqualTo("price_below_cost");
        assertThat(sellAt(justAbove, 4_101, ADMIN).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // A cost of exactly 800,000 is in the 400,001 to 800,000 band: floor 833,000.
        UUID topEdge = productAt(800_000);
        assertThat(code(sellAt(topEdge, 832_999, ADMIN))).isEqualTo("price_below_cost");
        assertThat(sellAt(topEdge, 833_000, ADMIN).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // One above it is the open ended top band: floor 844,001.
        UUID aboveTopEdge = productAt(800_001);
        assertThat(code(sellAt(aboveTopEdge, 844_000, ADMIN))).isEqualTo("price_below_cost");
        assertThat(sellAt(aboveTopEdge, 844_001, ADMIN).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    /** A pack line is judged on its line total against the cost of its pieces plus the minimum profit times them. */
    @Test
    void aPackLineIsJudgedOnItsLineTotal() {
        seedBand(0, 300);
        seedBand(8_001, 1_100);
        // Cost 5,000 a piece, floor 5,300; a pack of 3 pieces floors at 15,900.
        UUID item = productAt(5_000);
        UUID carton = api.unit("carton-pb");
        assertThat(api.post("/products/" + item + "/units", Map.of("unit_id", carton, "factor", "3"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);

        Map<String, Object> low = new LinkedHashMap<>();
        low.put("branch_id", t.headOffice());
        low.put("payment_method", "cash");
        low.put(
                "lines",
                List.of(Map.of("product_id", item, "unit_id", carton, "qty", "1", "unit_price_minor", 15_899)));
        assertThat(code(api.postKeyed(
                        "/sales", low, ADMIN, "*", UUID.randomUUID().toString())))
                .isEqualTo("price_below_cost");

        assertThat(check(item, carton, "1", 15_899, ADMIN).getBody().get("ok").asBoolean())
                .isFalse();
        assertThat(check(item, carton, "1", 15_900, ADMIN).getBody().get("ok").asBoolean())
                .isTrue();

        Map<String, Object> ok = new LinkedHashMap<>();
        ok.put("branch_id", t.headOffice());
        ok.put("payment_method", "cash");
        ok.put("lines", List.of(Map.of("product_id", item, "unit_id", carton, "qty", "1", "unit_price_minor", 15_900)));
        assertThat(api.postKeyed("/sales", ok, ADMIN, "*", UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
    }

    /** Issue #64: a custom role holding retail.price.below_cost still goes under the floor after bands are set. */
    @Test
    void theBelowCostPermissionStillBypassesTheFloor() {
        seedBand(0, 300);
        String custom = RetailTestSupport.SALES + ",retail.price.below_cost";
        assertThat(sellAt(product, 100, custom).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    // ---- the live check: yes or no only, no cost, same shape for every permission -----------

    /**
     * Issue #1064 amends the shape: every caller is told which rule applied, and only a caller who may see profit
     * (retail.profit.read) is also told the lowest price allowed, which is the cost plus the band.
     */
    @Test
    void theLiveCheckNeverCarriesCostAndNamesTheLowestPriceOnlyToACostReader() {
        seedBand(0, 300);
        // Cost 5,000, floor 5,300.
        ResponseEntity<JsonNode> admin = check(product, null, "1", 5_000, ADMIN);
        ResponseEntity<JsonNode> sales = check(product, null, "1", 5_000, RetailTestSupport.SALES);
        ResponseEntity<JsonNode> belowCostHolder =
                check(product, null, "1", 5_000, RetailTestSupport.SALES + ",retail.price.below_cost");
        for (ResponseEntity<JsonNode> r : List.of(admin, sales, belowCostHolder)) {
            assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(r.getBody().get("ok").asBoolean()).isFalse();
            assertThat(r.getBody().get("rule").asString()).isEqualTo("minimum_profit");
            assertThat(r.getBody().toString()).doesNotContain("cost");
        }
        assertThat(sales.getBody().propertyNames()).containsExactly("ok", "rule");
        assertThat(belowCostHolder.getBody().propertyNames()).containsExactly("ok", "rule");
        assertThat(admin.getBody().get("lowest_price_minor").asLong()).isEqualTo(5_300);
        // No band: the old rule, and nothing named.
        TestDatabase.owner()
                .sql("DELETE FROM retail_profit_bands WHERE tenant_id = ?")
                .param(t.tenantId())
                .update();
        JsonNode none = check(product, null, "1", 5_000, ADMIN).getBody();
        assertThat(none.get("rule").asString()).isEqualTo("above_cost");
        assertThat(none.has("lowest_price_minor")).isFalse();
    }

    @Test
    void theLiveCheckNeedsOnlyThePermissionToSellAtTheBranch() {
        ResponseEntity<JsonNode> refused = check(product, null, "1", 5_001, "retail.catalogue.manage");
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    // ---- editing the bands ------------------------------------------------------------------

    ResponseEntity<JsonNode> readBands() {
        return api.get("/settings/profit-bands", ADMIN);
    }

    ResponseEntity<JsonNode> saveBands(List<Map<String, Object>> bands, String etag) {
        return api.call(
                HttpMethod.PUT,
                "/settings/profit-bands",
                Map.of("bands", bands),
                ADMIN,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
    }

    @Test
    void savingTheBandsIsAuditedAndNeedsIfMatch() {
        ResponseEntity<JsonNode> read = readBands();
        assertThat(read.getBody().get("bands")).isEmpty();
        assertThat(read.getBody().get("version").asInt()).isEqualTo(1);

        ResponseEntity<JsonNode> noIfMatch =
                saveBands(List.of(Map.of("from_cost_minor", 0, "min_profit_minor", 300)), null);
        assertThat(noIfMatch.getStatusCode()).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);

        ResponseEntity<JsonNode> saved = saveBands(
                List.of(
                        Map.of("from_cost_minor", 0, "min_profit_minor", 300),
                        Map.of("from_cost_minor", 8_001, "min_profit_minor", 1_100)),
                read.getHeaders().getETag());
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(saved.getBody().get("bands")).hasSize(2);
        assertThat(saved.getBody().get("version").asInt()).isEqualTo(2);

        ResponseEntity<JsonNode> stale = saveBands(List.of(), read.getHeaders().getETag());
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);

        assertThat(sellAt(product, 5_299, ADMIN).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void savingOverlappingOrGappedBandsIsRefused() {
        String etag = readBands().getHeaders().getETag();
        ResponseEntity<JsonNode> overlap = saveBands(
                List.of(
                        Map.of("from_cost_minor", 0, "min_profit_minor", 300),
                        Map.of("from_cost_minor", 0, "min_profit_minor", 1_100)),
                etag);
        assertThat(overlap.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(overlap)).isEqualTo("profit_bands_overlap");

        ResponseEntity<JsonNode> gap =
                saveBands(List.of(Map.of("from_cost_minor", 5_000, "min_profit_minor", 300)), etag);
        assertThat(gap.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(gap)).isEqualTo("profit_bands_gap");

        // Nothing was saved: the table is still empty and the version unmoved.
        assertThat(readBands().getBody().get("bands")).isEmpty();
    }

    @Test
    void aNullBandIsRefusedAsAFieldProblemNeverA500() {
        String etag = readBands().getHeaders().getETag();
        ResponseEntity<JsonNode> result = saveBands(Arrays.asList((Map<String, Object>) null), etag);
        assertThat(result.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }
}
