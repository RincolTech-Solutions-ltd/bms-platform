package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.catalogue.PricesToCheck;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Prices to check (issue #1145, ADR-171, FR-RET-122): after a delivery at a higher cost, the items whose own selling price
 * no longer clears the cost or the minimum profit, each with a suggested price that keeps the old margin, never below the
 * floor, rounded up to the business's usual price ending; the price itself changes only through the audited price change.
 * Every name and amount is fabricated.
 */
class RetailPricesToCheckIT extends IntegrationTest {

    /** A price editor who may not read cost. */
    static final String PRICES_ONLY = "retail.price.edit,retail.catalogue.manage";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID item;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-prices-to-check", false, true);
        api = new RetailTestSupport(http, t);
        // The business's prices end in thousands and five hundreds.
        for (long sell : new long[] {3_000, 8_000, 10_000, 12_000}) {
            api.product("PC-F" + sell, 100, sell);
        }
        item = api.product("PC-ITEM", 5_000, 6_000);
        api.stockUp(t.headOffice(), item, "100");
    }

    ResponseEntity<JsonNode> restock(UUID product, long cost) {
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", product);
        line.put("cost_minor", cost);
        line.put("qty_by_branch", List.of(Map.of("branch_id", t.headOffice(), "qty", "10")));
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("purchased_on", "2026-01-15");
        body.put("payment_method", "cash");
        body.put("lines", List.of(line));
        ResponseEntity<JsonNode> r =
                api.postKeyed("/purchases", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r;
    }

    ResponseEntity<JsonNode> toCheck(String permissions, UUID... only) {
        StringBuilder q = new StringBuilder("/prices/to-check");
        for (int i = 0; i < only.length; i++) {
            q.append(i == 0 ? '?' : '&').append("product_id=").append(only[i]);
        }
        return api.get(q.toString(), permissions);
    }

    static List<String> codes(ResponseEntity<JsonNode> r) {
        List<String> out = new ArrayList<>();
        r.getBody().get("items").forEach(i -> out.add(i.get("code").asString()));
        return out;
    }

    static JsonNode only(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("count").asInt()).as("%s", r.getBody()).isEqualTo(1);
        return r.getBody().get("items").get(0);
    }

    @Test
    void frRet122_aDeliveryAtAHigherCostListsTheItemWithTheOldMarginRoundedToTheShopsEnding() {
        assertThat(codes(toCheck(ADMIN))).isEmpty();

        restock(item, 6_000);

        JsonNode row = only(toCheck(ADMIN));
        assertThat(row.get("code").asString()).isEqualTo("PC-ITEM");
        assertThat(row.get("reason").asString()).isEqualTo(PricesToCheck.BELOW_COST);
        assertThat(row.get("sell_minor").asLong()).isEqualTo(6_000);
        // The last price paid (6,000) is above the branch's average (about 5,091), so it is the cost checked.
        assertThat(row.get("cost_minor").asLong()).isEqualTo(6_000);
        assertThat(row.get("lowest_price_minor").asLong()).isEqualTo(6_001);
        // 6,000 x 6,000 / 5,000 = 7,200, up to the shop's 500 ending.
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(7_500);
        assertThat(row.get("version").asInt()).isPositive();
    }

    @Test
    void frRet122_anItemAboveCostButUnderItsMinimumProfitIsListedAtTheFloor() {
        TestDatabase.owner()
                .sql(
                        "INSERT INTO retail_profit_bands (tenant_id, from_cost_minor, min_profit_minor) VALUES (?, 0, 2000)")
                .params(t.tenantId())
                .update();
        UUID thin = api.product("PC-THIN", 5_000, 6_500);

        JsonNode row = only(toCheck(ADMIN, thin));
        assertThat(row.get("product_id").asString()).isEqualTo(thin.toString());
        assertThat(row.get("reason").asString()).isEqualTo(PricesToCheck.BELOW_MINIMUM_PROFIT);
        assertThat(row.get("lowest_price_minor").asLong()).isEqualTo(7_000);
        // No earlier cost to keep a margin from: the floor, already on the shop's ending.
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(7_000);
    }

    @Test
    void frRet122_theDeliveryItemsAloneWhenAsked() {
        UUID other = api.product("PC-OTHER", 2_000, 1_500);
        restock(item, 6_000);

        assertThat(codes(toCheck(ADMIN))).containsExactly("PC-ITEM", "PC-OTHER");
        assertThat(codes(toCheck(ADMIN, item))).containsExactly("PC-ITEM");
        assertThat(codes(toCheck(ADMIN, other))).containsExactly("PC-OTHER");
    }

    @Test
    void frRet122_noCostFiguresWithoutProfitReadAndNoListWithoutPriceEdit() {
        restock(item, 6_000);

        JsonNode row = only(toCheck(PRICES_ONLY));
        assertThat(row.has("cost_minor")).isFalse();
        assertThat(row.has("lowest_price_minor")).isFalse();
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(7_500);

        assertThat(toCheck(RetailTestSupport.SALES).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void frRet122_theSuggestionIsAppliedThroughTheAuditedPriceChangeAndTheItemLeavesTheList() {
        restock(item, 6_000);
        long suggested = only(toCheck(ADMIN)).get("suggested_sell_minor").asLong();

        ResponseEntity<JsonNode> changed =
                api.editPrices(item, Map.of("sell_minor", suggested, "reason", "Cost went up"), PRICES_ONLY);
        assertThat(changed.getStatusCode()).as("%s", changed.getBody()).isEqualTo(HttpStatus.OK);

        assertThat(codes(toCheck(ADMIN))).isEmpty();
        JsonNode history =
                api.get("/products/" + item + "/price-history", ADMIN).getBody().get("items");
        JsonNode last = history.get(history.size() - 1);
        assertThat(last.get("source").asString()).isEqualTo("manual");
        assertThat(last.get("new_sell_minor").asLong()).isEqualTo(suggested);
    }

    @Test
    void frRet122_tooManyItemsAtOnceIsRefused() {
        StringBuilder q = new StringBuilder("/prices/to-check?product_id=" + item);
        for (int i = 0; i < 100; i++) {
            q.append("&product_id=").append(UUID.randomUUID());
        }
        ResponseEntity<JsonNode> r = api.get(q.toString(), ADMIN);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }
}
