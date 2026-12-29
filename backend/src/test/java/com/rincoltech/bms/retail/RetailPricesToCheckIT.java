package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.TenantContext;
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
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Prices to check (issue #1145, ADR-171, FR-RET-122): after a delivery at a higher cost, the items whose own selling price
 * no longer clears the cost or the minimum profit, each with a suggested price that keeps the margin from before the rise,
 * never below the floor, rounded up to the business's usual price ending; the price itself changes only through the
 * audited price change. Every name and amount is fabricated.
 */
class RetailPricesToCheckIT extends IntegrationTest {

    /** A price editor who may not see profit: the list is cost figures, so not for them (ADR-171 decision 3). */
    static final String PRICES_ONLY = "retail.price.edit,retail.catalogue.manage";

    /** A cost reader who may not change prices. */
    static final String PROFIT_ONLY = "retail.profit.read,retail.stock.read";

    /** Switches the purchasing capability on. */
    static final String SETTINGS = "core.settings.manage";

    /** Receives goods against a supplier and voids the receipt. */
    static final String RECEIVER = ADMIN + ",retail.purchase.approve";

    @Autowired
    TestRestTemplate http;

    @Autowired
    PricesToCheck port;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID item;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-prices-to-check", false, true);
        api = new RetailTestSupport(http, t);
        // The business's prices all end in 500, half of them in 000.
        for (long sell : new long[] {3_000, 7_500, 10_000, 12_500}) {
            api.product("PC-F" + sell, 100, sell);
        }
        item = api.product("PC-ITEM", 5_000, 6_000);
        api.stockUp(t.headOffice(), item, "100");
    }

    /** A cash purchase of ten of each product at its cost, into one branch; answers the purchase's id. */
    static UUID restock(RetailTestSupport api, UUID branch, Map<UUID, Long> costs) {
        List<Map<String, Object>> lines = new ArrayList<>();
        costs.forEach((product, cost) -> {
            Map<String, Object> line = new LinkedHashMap<>();
            line.put("product_id", product);
            line.put("cost_minor", cost);
            line.put("qty_by_branch", List.of(Map.of("branch_id", branch, "qty", "10")));
            lines.add(line);
        });
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("purchased_on", "2026-01-15");
        body.put("payment_method", "cash");
        body.put("lines", lines);
        ResponseEntity<JsonNode> r =
                api.postKeyed("/purchases", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    UUID restock(UUID product, long cost) {
        return restock(api, t.headOffice(), Map.of(product, cost));
    }

    ResponseEntity<JsonNode> toCheck(String permissions) {
        return api.get("/prices/to-check", permissions);
    }

    ResponseEntity<JsonNode> raisedBy(UUID delivery) {
        return api.get("/prices/to-check?delivery_id=" + delivery, ADMIN);
    }

    static List<String> codes(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        List<String> out = new ArrayList<>();
        r.getBody().get("items").forEach(i -> out.add(i.get("code").asString()));
        assertThat(r.getBody().get("count").asInt()).isEqualTo(out.size());
        return out;
    }

    static JsonNode row(ResponseEntity<JsonNode> r, String code) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        for (JsonNode i : r.getBody().get("items")) {
            if (i.get("code").asString().equals(code)) {
                return i;
            }
        }
        throw new AssertionError(code + " is not listed: " + r.getBody());
    }

    @Test
    void frRet122_aDeliveryAtAHigherCostListsTheItemWithTheOldMarginRoundedToTheShopsEnding() {
        assertThat(codes(toCheck(ADMIN))).isEmpty();

        UUID delivery = restock(item, 6_000);

        assertThat(codes(toCheck(ADMIN))).containsExactly("PC-ITEM");
        JsonNode row = row(raisedBy(delivery), "PC-ITEM");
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
    void frRet122_aDeliveryListsOnlyTheItemsWhoseCostItRaised() {
        // Already too low before, and not in the delivery.
        api.product("PC-OTHER", 2_000, 1_500);
        // Too low too, and in the delivery, but bought at the same cost: the delivery made it no dearer.
        UUID same = api.product("PC-SAME", 3_000, 2_500);
        Map<UUID, Long> lines = new LinkedHashMap<>();
        lines.put(item, 6_000L);
        lines.put(same, 3_000L);
        UUID delivery = restock(api, t.headOffice(), lines);

        assertThat(codes(toCheck(ADMIN))).containsExactlyInAnyOrder("PC-ITEM", "PC-OTHER", "PC-SAME");
        assertThat(codes(raisedBy(delivery))).containsExactly("PC-ITEM");
        // A delivery that raised nothing lists nothing.
        assertThat(codes(raisedBy(restock(same, 3_000)))).isEmpty();
        assertThat(codes(raisedBy(UUID.randomUUID()))).isEmpty();
    }

    // JUSTIFICATION-A3: the review of PR #1156 (M1 to M3) asks for these three cases; the capability helper
    // elsewhere is package-private to retail.stock.
    @Test
    void frRet122_aDeliveryOntoAnItemAlreadyTooLowListsNothingEvenWhenItPutsTheBranchAverageUp() {
        // The head office holds 100 at an average of 5,000. Ten at 6,000 make the price of 6,000 too low.
        UUID first = restock(item, 6_000);
        assertThat(codes(raisedBy(first))).containsExactly("PC-ITEM");

        // Ten more at 6,000 into the same branch: its average goes up again (about 5,091 to about 5,167), but the cost
        // checked stays 6,000 and the price was too low already.
        UUID sameCost = restock(item, 6_000);
        assertThat(codes(raisedBy(sameCost))).isEmpty();
        // Ten at 6,500: the last price paid goes up, but from 6,000, a cost the price already did not clear.
        UUID dearer = restock(item, 6_500);
        assertThat(codes(raisedBy(dearer))).isEmpty();
        // Ten at 9,000 into the second branch: the last price paid goes up again, still not from a cost it cleared.
        UUID elsewhere = restock(api, t.secondBranch(), Map.of(item, 9_000L));
        assertThat(codes(raisedBy(elsewhere))).isEmpty();

        // The delivery that made it too low still counts, and the item is still listed.
        assertThat(codes(raisedBy(first))).containsExactly("PC-ITEM");
        assertThat(codes(toCheck(ADMIN))).containsExactly("PC-ITEM");
    }

    @Test
    void frRet122_aVoidedPurchaseListsNothingAndItsRiseIsNotTheMarginKept() {
        // Ten at 8,000 into the head office make the price of 6,000 too low.
        UUID mistaken = restock(item, 8_000);
        assertThat(codes(raisedBy(mistaken))).containsExactly("PC-ITEM");
        // Ten at 9,000 into the second branch, when the price was already too low.
        restock(api, t.secondBranch(), Map.of(item, 9_000L));

        ResponseEntity<JsonNode> voided = api.postKeyed(
                "/purchases/" + mistaken + "/void",
                Map.of("reason", "Typed the wrong delivery"),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(voided.getStatusCode()).as("%s", voided.getBody()).isEqualTo(HttpStatus.OK);

        // Still too low for another reason: the second branch holds it at 9,000 and the later purchase keeps the last
        // price paid. The voided purchase lists nothing.
        JsonNode row = row(toCheck(ADMIN), "PC-ITEM");
        assertThat(row.get("cost_minor").asLong()).isEqualTo(9_000);
        assertThat(codes(raisedBy(mistaken))).isEmpty();
        // The voided rise (5,000 to 8,000 at 6,000) would keep 9,000 x 6,000 / 5,000 = 10,800, up to 11,000. With it
        // undone no rise from a price that cleared its floor is left: the floor, 9,001, up to the shop's 500 ending.
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(9_500);
    }

    @Test
    void frRet122_aGoodsReceiptListsWhatItMadeTooLowAndNothingOnceVoided() {
        capability("purchasing");
        UUID supplier = RetailTestSupport.id(api.post("/suppliers", Map.of("name", "Test Supplier 01"), RECEIVER));
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", item);
        line.put("qty", "10");
        line.put("cost_minor", 7_000L);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("supplier_id", supplier);
        body.put("branch_id", t.headOffice());
        body.put("lines", List.of(line));
        ResponseEntity<JsonNode> received = api.postKeyed(
                "/goods-receipts", body, RECEIVER, "*", UUID.randomUUID().toString());
        assertThat(received.getStatusCode()).as("%s", received.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID receipt = RetailTestSupport.id(received);

        JsonNode row = row(raisedBy(receipt), "PC-ITEM");
        assertThat(row.get("cost_minor").asLong()).isEqualTo(7_000);
        // 7,000 x 6,000 / 5,000 = 8,400, up to the shop's 500 ending.
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(8_500);
        // Ten at 9,000 into the second branch, when the price was already too low: the item stays listed after the
        // void, so the void itself, not the item leaving the list, is what empties the receipt's note.
        restock(api, t.secondBranch(), Map.of(item, 9_000L));
        assertThat(codes(raisedBy(receipt))).containsExactly("PC-ITEM");

        ResponseEntity<JsonNode> voided = api.postKeyed(
                "/goods-receipts/" + receipt + "/void",
                Map.of("reason", "Wrong supplier"),
                RECEIVER,
                "*",
                UUID.randomUUID().toString());
        assertThat(voided.getStatusCode()).as("%s", voided.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode after = row(toCheck(ADMIN), "PC-ITEM");
        assertThat(after.get("cost_minor").asLong()).isEqualTo(9_000);
        assertThat(codes(raisedBy(receipt))).isEmpty();
        // The voided rise (5,000 to 7,000 at 6,000) would keep 9,000 x 6,000 / 5,000 = 10,800, up to 11,000. It is
        // passed over: the floor, 9,001, up to the shop's 500 ending.
        assertThat(after.get("suggested_sell_minor").asLong()).isEqualTo(9_500);
    }

    // JUSTIFICATION-A3: the last review verdict on PR #1156 asks for each of these four cases as its own IT.
    @Test
    void frRet122_anOlderDeliveryCountsNoLongerOnceRepricedAndALaterDeliveryMadeItTooLowAgain() {
        // A: 5,000 to 6,000 makes the price of 6,000 too low.
        UUID first = restock(item, 6_000);
        assertThat(codes(raisedBy(first))).containsExactly("PC-ITEM");
        // The owner reprices to 7,000, which clears the cost of 6,000.
        assertThat(api.editPrices(item, Map.of("sell_minor", 7_000), ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(codes(toCheck(ADMIN))).isEmpty();
        // Months later C: 6,000 to 8,000 makes 7,000 too low.
        UUID later = restock(item, 8_000);

        // Reopening A's page names nothing: C made it too low, not A.
        assertThat(codes(raisedBy(first))).isEmpty();
        assertThat(codes(raisedBy(later))).containsExactly("PC-ITEM");
        // C's margin: 8,000 x 7,000 / 6,000 = 9,334, up to the shop's 500 ending; A's (8,000 x 6,000 / 5,000 = 9,600)
        // would give 10,000.
        assertThat(row(toCheck(ADMIN), "PC-ITEM").get("suggested_sell_minor").asLong())
                .isEqualTo(9_500);
        assertThat(row(raisedBy(later), "PC-ITEM").get("suggested_sell_minor").asLong())
                .isEqualTo(9_500);
    }

    @Test
    void frRet122_aBranchSoldOutKeepsItsAverageButDoesNotSetTheCost() {
        // Ten at 9,000 into the second branch, then ten at 5,500 into the head office: the last price paid is 5,500.
        restock(api, t.secondBranch(), Map.of(item, 9_000L));
        restock(item, 5_500);
        assertThat(row(toCheck(ADMIN), "PC-ITEM").get("cost_minor").asLong()).isEqualTo(9_000);

        // The second branch is counted to none: a movement out leaves its average at 9,000, but it holds none.
        api.stockUp(t.secondBranch(), item, "0");
        Long average = TestDatabase.owner()
                .sql("""
                        SELECT avg_cost_minor FROM retail_stock_balances
                         WHERE tenant_id = ? AND branch_id = ? AND product_id = ? AND qty = 0
                        """)
                .params(t.tenantId(), t.secondBranch(), item)
                .query(Long.class)
                .single();
        assertThat(average).isEqualTo(9_000L);

        // The cost checked is the last price paid, 5,500, which 6,000 clears.
        assertThat(codes(toCheck(ADMIN))).isEmpty();
    }

    @Test
    void frRet122_aDeliveryOntoAnItemTooLowOnlyThroughABranchAverageIsStillCounted() {
        // ADR-171 decision 1, the known gap: the check before a delivery reads the last price paid then, not the branch
        // averages then. The second branch holds ten at 9,000, so 6,000 is too low there; then the head office buys at
        // 5,500, putting the last price paid down.
        UUID dear = restock(api, t.secondBranch(), Map.of(item, 9_000L));
        restock(item, 5_500);
        assertThat(codes(toCheck(ADMIN))).containsExactly("PC-ITEM");

        // 5,500 to 5,800 at 6,000: 6,000 cleared the last price paid then, so this delivery is counted although the
        // item was already too low through the second branch's average.
        UUID small = restock(item, 5_800);
        JsonNode row = row(raisedBy(small), "PC-ITEM");
        assertThat(row.get("cost_minor").asLong()).isEqualTo(9_000);
        // Its margin is kept: 9,000 x 6,000 / 5,500 = 9,819, up to 10,000 (the 9,000 delivery's would give 11,000).
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(10_000);
        // The delivery that really made it too low is no longer the latest rise.
        assertThat(codes(raisedBy(dear))).isEmpty();
    }

    @Test
    void frRet122_thePortAnswersNothingWithNoTenantBound() {
        restock(item, 6_000);

        assertThat(TenantContext.callAs(t.tenantId(), () -> port.list()))
                .extracting(PricesToCheck.Item::code)
                .containsExactly("PC-ITEM");
        // Outside a tenant (a job not run through TenantJobs) the port fails closed instead of reading every business.
        assertThat(port.list()).isEmpty();
        assertThat(port.raisedBy(UUID.randomUUID())).isEmpty();
    }

    void capability(String key) {
        String etag = api.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of(key, true),
                SETTINGS,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    @Test
    void frRet122_theBranchAverageCountsWhenItIsAboveTheLastPricePaid() {
        // Ten at 9,000 into the second branch, then ten at 5,500 into the head office: the last price paid is 5,500,
        // but the second branch holds the item at an average of 9,000, so a sale there would be below cost.
        restock(api, t.secondBranch(), Map.of(item, 9_000L));
        restock(item, 5_500);

        JsonNode row = row(toCheck(ADMIN), "PC-ITEM");
        assertThat(row.get("cost_minor").asLong()).isEqualTo(9_000);
        assertThat(row.get("reason").asString()).isEqualTo(PricesToCheck.BELOW_COST);
        // The rise that made it too low was 5,000 to 9,000 at a price of 6,000: 9,000 x 6,000 / 5,000 = 10,800, up to
        // 11,000.
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(11_000);
    }

    @Test
    void frRet122_theMarginKeptIsTheOneFromTheRiseThatMadeThePriceTooLow() {
        // 5,000 to 6,000 made 6,000 too low; 6,000 to 6,500 came after, when it was already too low.
        restock(item, 6_000);
        restock(item, 6_500);

        // 6,500 x 6,000 / 5,000 = 7,800, up to 8,000; the later rise's margin (none) would have given 7,000.
        assertThat(row(toCheck(ADMIN), "PC-ITEM").get("suggested_sell_minor").asLong())
                .isEqualTo(8_000);
    }

    @Test
    void frRet122_anItemAboveCostButUnderItsMinimumProfitIsListedAtTheFloor() {
        TestDatabase.owner()
                .sql(
                        "INSERT INTO retail_profit_bands (tenant_id, from_cost_minor, min_profit_minor) VALUES (?, 0, 2000)")
                .params(t.tenantId())
                .update();
        api.product("PC-THIN", 5_000, 6_500);

        JsonNode row = row(toCheck(ADMIN), "PC-THIN");
        assertThat(row.get("reason").asString()).isEqualTo(PricesToCheck.BELOW_MINIMUM_PROFIT);
        assertThat(row.get("lowest_price_minor").asLong()).isEqualTo(7_000);
        // No earlier cost to keep a margin from: the floor, already on the shop's ending.
        assertThat(row.get("suggested_sell_minor").asLong()).isEqualTo(7_000);
    }

    @Test
    void frRet122_anItemWithNoSellingPriceYetIsNeverListed() {
        UUID unpriced = api.product("PC-NEW", 2_000, 2_500);
        TestDatabase.owner()
                .sql("UPDATE retail_products SET sell_minor = 0 WHERE tenant_id = ? AND id = ?")
                .params(t.tenantId(), unpriced)
                .update();

        assertThat(codes(toCheck(ADMIN))).isEmpty();
    }

    @Test
    void frRet122_theListNeedsBothThePricePermissionAndTheCostPermission() {
        restock(item, 6_000);

        assertThat(toCheck(PRICES_ONLY).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(toCheck(PROFIT_ONLY).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(toCheck(RetailTestSupport.SALES).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(codes(toCheck(PRICES_ONLY + ",retail.profit.read"))).containsExactly("PC-ITEM");
    }

    @Test
    void frRet122_theSuggestionIsAppliedThroughTheAuditedPriceChangeAndTheItemLeavesTheList() {
        restock(item, 6_000);
        long suggested =
                row(toCheck(ADMIN), "PC-ITEM").get("suggested_sell_minor").asLong();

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
    void frRet122_anItemChangedMeanwhileIsRefusedWithAConflictAndTheOthersAreChanged() {
        UUID second = api.product("PC-SECOND", 4_000, 4_500);
        Map<UUID, Long> lines = new LinkedHashMap<>();
        lines.put(item, 6_000L);
        lines.put(second, 5_000L);
        restock(api, t.headOffice(), lines);
        ResponseEntity<JsonNode> list = toCheck(ADMIN);
        JsonNode first = row(list, "PC-ITEM");
        JsonNode other = row(list, "PC-SECOND");
        // Someone else changes the first item's price while the list is open.
        assertThat(api.editPrices(item, Map.of("sell_minor", 6_500), ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.OK);

        ResponseEntity<JsonNode> stale = pressUpdate(first);
        ResponseEntity<JsonNode> fresh = pressUpdate(other);

        assertThat(stale.getStatusCode()).as("%s", stale.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(fresh.getStatusCode()).as("%s", fresh.getBody()).isEqualTo(HttpStatus.OK);
        // The first item's own new price (6,500) already clears its cost; the second took its suggestion.
        assertThat(codes(toCheck(ADMIN))).isEmpty();
    }

    /** What Update prices sends for one row: the row's version, its suggestion and one key of its own. */
    ResponseEntity<JsonNode> pressUpdate(JsonNode row) {
        return api.call(
                HttpMethod.POST,
                "/products/" + row.get("product_id").asString() + "/prices",
                Map.of("sell_minor", row.get("suggested_sell_minor").asLong(), "reason", "Cost went up"),
                ADMIN,
                "*",
                Map.of(
                        "If-Match",
                        "\"" + row.get("version").asInt() + "\"",
                        "Idempotency-Key",
                        UUID.randomUUID().toString()));
    }

    @Test
    void frRet122_anotherBusinessesItemsAndDeliveriesAreNeverSeen() {
        TestDatabase.Fixture elsewhere = TestDatabase.tenant("retail-prices-to-check-other", false, true);
        RetailTestSupport theirs = new RetailTestSupport(http, elsewhere);
        UUID their = theirs.product("PC-THEIRS", 5_000, 6_000);
        UUID theirDelivery = restock(theirs, elsewhere.headOffice(), Map.of(their, 7_000L));
        assertThat(codes(theirs.get("/prices/to-check", ADMIN))).containsExactly("PC-THEIRS");

        restock(item, 6_000);

        assertThat(codes(toCheck(ADMIN))).containsExactly("PC-ITEM");
        assertThat(codes(raisedBy(theirDelivery))).isEmpty();
    }
}
