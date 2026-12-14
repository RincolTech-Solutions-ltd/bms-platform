package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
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
 * Issue #815: the item search of the sale screen (and so the copy a phone keeps for selling offline) carries, with a branch,
 * the level at or below which the item is low there: the branch's own minimum, else the item's, else the stock list's
 * low_stock_threshold. Without a branch it is absent. Issue #1125 (FR-RET-120, ADR-165): that threshold is the business's
 * own low stock level, and the stock lists, Home, the dashboard and the sale screen all read it and agree. Fabricated items
 * and quantities.
 */
class RetailSaleStockWarningIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("stockwarn", false, true);
        api = new RetailTestSupport(http, t);
    }

    void minimum(UUID product, UUID branch, String qty) {
        Map<String, Object> body = new HashMap<>();
        body.put("min_qty", qty);
        String path = "/products/" + product + "/stock-minimum" + (branch == null ? "" : "/branches/" + branch);
        assertThat(api.call(HttpMethod.PUT, path, body, ADMIN, "*", Map.of()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }

    JsonNode found(String code, UUID branch) {
        ResponseEntity<JsonNode> r =
                api.get("/products?query=" + code + (branch == null ? "" : "&branch_id=" + branch), SALES);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        for (JsonNode p : r.getBody().get("items")) {
            if (p.get("code").asString().equals(code)) {
                return p;
            }
        }
        throw new AssertionError(code + " not found");
    }

    @Test
    void anItemWithNoMinimumIsLowAtTheStockListsThreshold() {
        api.product("WARN-1", 600, 1_000);
        String threshold = api.get("/stock?branch_id=" + t.headOffice(), ADMIN)
                .getBody()
                .get("low_stock_threshold")
                .asString();
        JsonNode item = found("WARN-1", t.headOffice());
        assertThat(item.get("qty").asString()).isEqualTo("0.000");
        assertThat(item.get("low_stock_level").asString()).isEqualTo(threshold);
        assertThat(found("WARN-1", null).has("low_stock_level")).isFalse();
    }

    @Test
    void theBranchsOwnMinimumWinsOverTheItemsMinimum() {
        UUID product = api.product("WARN-2", 600, 1_000);
        minimum(product, null, "8");
        minimum(product, t.headOffice(), "3");
        assertThat(found("WARN-2", t.headOffice()).get("low_stock_level").asString())
                .isEqualTo("3.000");
        assertThat(found("WARN-2", t.secondBranch()).get("low_stock_level").asString())
                .isEqualTo("8.000");
    }

    @Test
    void theBarcodeLookupCarriesTheLevelToo() {
        UUID product = api.product("WARN-3", 600, 1_000);
        minimum(product, null, "12");
        api.stockUp(t.headOffice(), product, "4");
        ResponseEntity<JsonNode> code =
                api.post("/products/barcodes/generate", Map.of("product_ids", new UUID[] {product}), ADMIN);
        assertThat(code.getStatusCode().is2xxSuccessful())
                .as("%s", code.getBody())
                .isTrue();
        String barcode =
                found("WARN-3", null).get("barcodes").get(0).get("code").asString();
        JsonNode looked = api.get("/products/by-barcode/" + barcode + "?branch_id=" + t.headOffice(), SALES)
                .getBody()
                .get("product");
        assertThat(looked.get("qty").asString()).isEqualTo("4.000");
        assertThat(looked.get("low_stock_level").asString()).isEqualTo("12.000");
    }

    /** Saves the business's low stock level through the retail settings route, under the settings version. */
    void businessLevel(int level) {
        ResponseEntity<JsonNode> read = api.get("/settings/capabilities", "core.settings.manage");
        ResponseEntity<JsonNode> saved = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("low_stock_level", level),
                "core.settings.manage",
                "*",
                Map.of("If-Match", read.getHeaders().getETag()));
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(saved.getBody().get("low_stock_level").asInt()).isEqualTo(level);
    }

    List<String> lowCodes(String path) {
        ResponseEntity<JsonNode> r = api.get(path, ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        List<String> codes = new ArrayList<>();
        r.getBody().get("items").forEach(i -> codes.add(i.get("code").asString()));
        return codes;
    }

    /** Every place that judges low stock agrees on {@code low} at head office, with {@code threshold} reported. */
    void agree(String threshold, List<String> low) {
        String hq = t.headOffice().toString();
        assertThat(api.get("/stock?branch_id=" + hq, ADMIN)
                        .getBody()
                        .get("low_stock_threshold")
                        .asString())
                .isEqualTo(threshold);
        assertThat(api.get("/stock/all-branches", ADMIN)
                        .getBody()
                        .get("low_stock_threshold")
                        .asString())
                .isEqualTo(threshold);
        JsonNode stock = api.get("/reports/dashboard", ADMIN).getBody().get("stock");
        assertThat(stock.get("low_stock_threshold").asString()).isEqualTo(threshold);
        assertThat(lowCodes("/stock?branch_id=" + hq + "&stock_level=low")).containsExactlyElementsOf(low);
        assertThat(lowCodes("/stock/all-branches?stock_level=low")).containsExactlyElementsOf(low);
        assertThat(stock.get("low_stock").asInt()).isEqualTo(low.size());
        assertThat(api.get("/reports/home?branch_id=" + hq, ADMIN)
                        .getBody()
                        .get("low_stock")
                        .asInt())
                .isEqualTo(low.size());
        for (String code : List.of("WARN-4", "WARN-5", "WARN-6")) {
            // The sale screen says Only N left at or below the level it is sent; none sent means no warning.
            JsonNode item = found(code, t.headOffice());
            boolean warns = item.has("low_stock_level")
                    && new BigDecimal(item.get("qty").asString())
                                    .compareTo(new BigDecimal(
                                            item.get("low_stock_level").asString()))
                            <= 0;
            assertThat(warns).as("%s on the sale screen", code).isEqualTo(low.contains(code));
        }
    }

    @Test
    void frRet120TheBusinessLevelIsTheOneTheStockListsHomeTheDashboardAndTheSaleScreenUse() {
        UUID four = api.product("WARN-4", 600, 1_000);
        api.stockUp(t.headOffice(), four, "4");
        UUID own = api.product("WARN-5", 600, 1_000);
        api.stockUp(t.headOffice(), own, "4");
        minimum(own, null, "6");
        UUID twelve = api.product("WARN-6", 600, 1_000);
        api.stockUp(t.headOffice(), twelve, "12");

        // Never set: 10, as before issue #1125.
        assertThat(api.get("/settings/capabilities", "core.settings.manage")
                        .getBody()
                        .get("low_stock_level")
                        .asInt())
                .isEqualTo(10);
        agree("10.000", List.of("WARN-4", "WARN-5"));
        assertThat(found("WARN-4", t.headOffice()).get("low_stock_level").asString())
                .isEqualTo("10.000");

        // 2, a slow mover's level: WARN-4 is no longer low, WARN-5 still is by its own level.
        businessLevel(2);
        agree("2.000", List.of("WARN-5"));
        assertThat(found("WARN-4", t.headOffice()).get("low_stock_level").asString())
                .isEqualTo("2.000");

        businessLevel(12);
        agree("12.000", List.of("WARN-4", "WARN-5", "WARN-6"));

        // 0: an item is low only by its own level, and the sale screen is sent no level for the others.
        businessLevel(0);
        agree("0.000", List.of("WARN-5"));
        assertThat(found("WARN-4", t.headOffice()).has("low_stock_level")).isFalse();
        assertThat(found("WARN-5", t.headOffice()).get("low_stock_level").asString())
                .isEqualTo("6.000");
    }

    @Test
    void frRet120TheLevelIsAWholeNumberFromZeroTo100000() {
        for (Object bad : new Object[] {-1, 100_001}) {
            ResponseEntity<JsonNode> read = api.get("/settings/capabilities", "core.settings.manage");
            ResponseEntity<JsonNode> refused = api.call(
                    HttpMethod.PUT,
                    "/settings/capabilities",
                    Map.of("low_stock_level", bad),
                    "core.settings.manage",
                    "*",
                    Map.of("If-Match", read.getHeaders().getETag()));
            assertThat(refused.getStatusCode().is4xxClientError())
                    .as("%s: %s", bad, refused.getBody())
                    .isTrue();
        }
        assertThat(api.get("/settings/capabilities", "core.settings.manage")
                        .getBody()
                        .get("low_stock_level")
                        .asInt())
                .isEqualTo(10);
    }
}
