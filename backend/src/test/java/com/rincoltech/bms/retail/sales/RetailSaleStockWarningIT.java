package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.reports.RetailBriefFacts;
import java.math.BigDecimal;
import java.time.LocalDate;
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
 * own low stock level, and the stock lists, the stock summary, Home, the dashboard with its shop rows, the daily brief and the
 * sale screen all read it and agree; at 0 an out of stock item with no level of its own is still low (low includes out).
 * Fabricated items and quantities.
 */
class RetailSaleStockWarningIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    @Autowired
    RetailBriefFacts briefFacts;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("stockwarn", false, true);
        // Issue #1289 (ADR-203): these tests pin the level rule, so the selling rule of the low count is off.
        RetailTestSupport.sellingRuleOff(t);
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

    /**
     * Every place that judges low stock agrees on {@code low} at head office, with {@code threshold} reported: the branch
     * list, All branches, the stock summary by shop, the dashboard's figure and its head office row, Home, the daily brief
     * and the sale screen. Only head office holds stock, so every branch together is head office.
     */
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
        JsonNode dashboard = api.get("/reports/dashboard", ADMIN).getBody();
        JsonNode stock = dashboard.get("stock");
        assertThat(stock.get("low_stock_threshold").asString()).isEqualTo(threshold);
        assertThat(lowCodes("/stock?branch_id=" + hq + "&stock_level=low")).containsExactlyElementsOf(low);
        assertThat(lowCodes("/stock/all-branches?stock_level=low")).containsExactlyElementsOf(low);
        assertThat(stock.get("low_stock").asInt()).isEqualTo(low.size());
        assertThat(api.get("/reports/home?branch_id=" + hq, ADMIN)
                        .getBody()
                        .get("low_stock")
                        .asInt())
                .isEqualTo(low.size());
        // The stock summary by shop (StockSummaryRepository) and the dashboard's head office row (positions).
        JsonNode summary = api.get("/stock/summary?group_by=branch&stock_level=low", ADMIN)
                .getBody()
                .get("items");
        assertThat(summary).hasSize(1);
        assertThat(summary.get(0).get("key").asString()).isEqualTo(hq);
        assertThat(summary.get(0).get("items_count").asLong()).isEqualTo(low.size());
        JsonNode hqRow = null;
        for (JsonNode s : dashboard.get("shops")) {
            if (s.get("branch_id").asString().equals(hq)) {
                hqRow = s;
            }
        }
        assertThat(hqRow).as("the head office row").isNotNull();
        assertThat(hqRow.get("low_stock").asInt()).isEqualTo(low.size());
        // The daily brief's facts, read as the job reads them.
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        RetailBriefFacts.FactSet facts = TenantContext.callAs(t.tenantId(), () -> briefFacts.forOwner(today));
        assertThat(facts.facts())
                .filteredOn(f -> f.key().equals("stock.low"))
                .singleElement()
                .extracting(RetailBriefFacts.Fact::value)
                .isEqualTo((long) low.size());
        for (String code : List.of("WARN-4", "WARN-5", "WARN-6", "WARN-7")) {
            // The sale screen says Out of stock at zero or below, and Only N left at or below the level it is
            // sent; none sent means no Only N left.
            JsonNode item = found(code, t.headOffice());
            BigDecimal qty = new BigDecimal(item.get("qty").asString());
            boolean warns = qty.signum() <= 0
                    || (item.has("low_stock_level")
                            && qty.compareTo(new BigDecimal(
                                            item.get("low_stock_level").asString()))
                                    <= 0);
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
        // Stocked and sold down to zero: out of stock, with no level of its own.
        UUID out = api.product("WARN-7", 600, 1_000);
        api.stockUp(t.headOffice(), out, "4");
        ResponseEntity<JsonNode> sold = api.sell(t.headOffice(), "cash", out, "4");
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);

        // Never set: 10, as before issue #1125.
        assertThat(api.get("/settings/capabilities", "core.settings.manage")
                        .getBody()
                        .get("low_stock_level")
                        .asInt())
                .isEqualTo(10);
        agree("10.000", List.of("WARN-4", "WARN-5", "WARN-7"));
        assertThat(found("WARN-4", t.headOffice()).get("low_stock_level").asString())
                .isEqualTo("10.000");

        // 2, a slow mover's level: WARN-4 is no longer low, WARN-5 still is by its own level.
        businessLevel(2);
        agree("2.000", List.of("WARN-5", "WARN-7"));
        assertThat(found("WARN-4", t.headOffice()).get("low_stock_level").asString())
                .isEqualTo("2.000");

        businessLevel(12);
        agree("12.000", List.of("WARN-4", "WARN-5", "WARN-6", "WARN-7"));

        // 0: an item with no level of its own is low only when out (WARN-7, still in Low, as low includes out); WARN-5
        // is low by its own level; the sale screen is sent no level for the others and says Out of stock for WARN-7.
        businessLevel(0);
        agree("0.000", List.of("WARN-5", "WARN-7"));
        assertThat(api.get("/reports/dashboard", ADMIN)
                        .getBody()
                        .get("stock")
                        .get("out_of_stock")
                        .asInt())
                .isEqualTo(1);
        assertThat(lowCodes("/stock?branch_id=" + t.headOffice() + "&stock_level=out"))
                .containsExactly("WARN-7");
        assertThat(found("WARN-7", t.headOffice()).has("low_stock_level")).isFalse();
        assertThat(found("WARN-4", t.headOffice()).has("low_stock_level")).isFalse();
        assertThat(found("WARN-5", t.headOffice()).get("low_stock_level").asString())
                .isEqualTo("6.000");
    }

    @Test
    void frRet120TheLevelIsAWholeNumberFromZeroTo100000() {
        // Out of range, a fraction and a quoted number: the same 422 on low_stock_level, nothing coerced or saved.
        for (Object bad : new Object[] {-1, 100_001, 2.5, "4"}) {
            ResponseEntity<JsonNode> read = api.get("/settings/capabilities", "core.settings.manage");
            ResponseEntity<JsonNode> refused = api.call(
                    HttpMethod.PUT,
                    "/settings/capabilities",
                    Map.of("low_stock_level", bad),
                    "core.settings.manage",
                    "*",
                    Map.of("If-Match", read.getHeaders().getETag()));
            assertThat(refused.getStatusCode())
                    .as("%s: %s", bad, refused.getBody())
                    .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(refused.getBody().get("code").asString()).isEqualTo("validation_failed");
            assertThat(refused.getBody().get("errors").get(0).get("field").asString())
                    .as("%s", bad)
                    .isEqualTo("low_stock_level");
        }
        assertThat(api.get("/settings/capabilities", "core.settings.manage")
                        .getBody()
                        .get("low_stock_level")
                        .asInt())
                .isEqualTo(10);
    }
}
