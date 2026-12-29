package com.rincoltech.bms.retail.stock;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.HeldLocks;
import java.math.BigDecimal;
import java.sql.Connection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Quick add to several shops (issue #1161, ADR-174, FR-RET-79): one request makes the item once and adds each shop's pieces
 * there, under one Idempotency-Key, each shop checked for its own permissions before anything is made; bought, one purchase
 * whose share at each shop leaves that shop's own cash, or is owed to the supplier on credit. Fabricated data.
 */
class RetailQuickAddShopsIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID hq;
    UUID br2;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-quick-shops", false, true);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        br2 = t.secondBranch();
    }

    ResponseEntity<JsonNode> quickAdd(Map<String, Object> body, String key) {
        return api.postKeyed("/quick-add", body, ADMIN, "*", key);
    }

    Map<String, Object> split(String name, long cost, String atHq, String atBr2) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("description", name);
        body.put("sell_minor", cost * 2);
        body.put("cost_minor", cost);
        body.put("shops", List.of(Map.of("branch_id", hq, "qty", atHq), Map.of("branch_id", br2, "qty", atBr2)));
        return body;
    }

    BigDecimal stockAt(UUID branch, UUID product) {
        return TestDatabase.owner()
                .sql("SELECT coalesce(sum(qty), 0) FROM retail_stock_balances WHERE branch_id = ? AND product_id = ?")
                .params(branch, product)
                .query(BigDecimal.class)
                .single();
    }

    long scalar(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    /** Debits less credits on the account of `systemKey` at `branch`, from entries of `sourceType`. */
    long at(String systemKey, String sourceType, UUID branch) {
        return scalar("""
                        SELECT coalesce(sum(l.debit - l.credit), 0) FROM journal_lines l
                          JOIN journal_entries j ON j.id = l.entry_id
                          JOIN gl_accounts a ON a.id = l.account_id
                         WHERE l.tenant_id = ? AND a.system_key = ? AND j.source_type = ? AND j.branch_id = ?
                        """, t.tenantId(), systemKey, sourceType, branch);
    }

    static UUID productOf(ResponseEntity<JsonNode> r) {
        return UUID.fromString(r.getBody().get("product_id").asString());
    }

    @Test
    void oneTapMakesTheItemOnceAndAddsEachShopsPiecesAsOpeningStock() {
        ResponseEntity<JsonNode> r =
                quickAdd(split("Test Lamp", 1_000, "10", "5"), UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID product = productOf(r);
        assertThat(stockAt(hq, product)).isEqualByComparingTo("10");
        assertThat(stockAt(br2, product)).isEqualByComparingTo("5");
        assertThat(r.getBody().get("qty").asString()).isEqualTo("15");
        assertThat(r.getBody().get("shops").size()).isEqualTo(2);
        assertThat(scalar(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = 'Test Lamp'",
                        t.tenantId()))
                .isEqualTo(1);
        assertThat(scalar(
                        "SELECT count(*) FROM retail_stock_movements WHERE product_id = ? AND kind = 'opening'",
                        product))
                .isEqualTo(2);
        assertThat(at("inventory", "retail.quick_add", hq)).isEqualTo(10_000);
        assertThat(at("inventory", "retail.quick_add", br2)).isEqualTo(5_000);
    }

    @Test
    void aSplitBoughtWithCashIsOnePurchaseAndEachShopPaysItsShareFromItsOwnCash() {
        Map<String, Object> body = split("Test Bucket", 2_000, "3", "7");
        body.put("paid_from", "cash");
        ResponseEntity<JsonNode> r = quickAdd(body, UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID product = productOf(r);
        assertThat(r.getBody().get("paid_minor").asLong()).isEqualTo(20_000);
        assertThat(scalar("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        assertThat(stockAt(hq, product)).isEqualByComparingTo("3");
        assertThat(stockAt(br2, product)).isEqualByComparingTo("7");
        assertThat(at("cash_on_hand", "retail.purchase", hq)).isEqualTo(-6_000);
        assertThat(at("cash_on_hand", "retail.purchase", br2)).isEqualTo(-14_000);
        // Nothing posts to opening balance equity when the goods were bought.
        assertThat(scalar(
                        "SELECT count(*) FROM retail_stock_movements WHERE product_id = ? AND kind = 'opening'",
                        product))
                .isZero();
        JsonNode shops = r.getBody().get("shops");
        long paid = 0;
        for (JsonNode s : shops) {
            paid += s.get("paid_minor").asLong();
        }
        assertThat(paid).isEqualTo(20_000);
    }

    @Test
    void onCreditTheSupplierIsOwedAndNoCashLeaves() {
        UUID supplier = RetailTestSupport.id(api.post("/suppliers", Map.of("name", "Test Supplier 01"), ADMIN));
        Map<String, Object> body = split("Test Basin", 1_500, "2", "2");
        body.put("paid_from", "credit");
        ResponseEntity<JsonNode> noSupplier = quickAdd(body, UUID.randomUUID().toString());
        assertThat(noSupplier.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(noSupplier.getBody().toString()).contains("supplier_id");

        body.put("supplier_id", supplier);
        ResponseEntity<JsonNode> r = quickAdd(body, UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(scalar(
                        "SELECT count(*) FROM retail_purchases WHERE tenant_id = ? AND payment_method = 'credit'"
                                + " AND supplier_id = ? AND total_minor = 6000",
                        t.tenantId(),
                        supplier))
                .isEqualTo(1);
        assertThat(at("cash_on_hand", "retail.purchase", hq)).isZero();
        assertThat(at("cash_on_hand", "retail.purchase", br2)).isZero();
    }

    @Test
    void eachShopIsCheckedBeforeAnythingIsMade() {
        String counter = "retail.catalogue.manage,retail.stock.read,retail.profit.read,retail.stocktake.count";
        Map<String, Object> body = split("Test Stool", 3_000, "1", "1");
        // Counting held only at the head office: the second shop refuses, and nothing is made.
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.POST,
                "/quick-add",
                body,
                counter,
                "*",
                Map.of(
                        "Idempotency-Key",
                        UUID.randomUUID().toString(),
                        "X-Dev-Scopes",
                        "retail.stocktake.commit=" + hq));
        // Review of #1163: refused for the shop itself (no counting there), never for a problem in the request.
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isIn(HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND);
        assertThat(r.getBody().get("code").asString()).isIn("permission_denied", "unknown_branch");
        // Buying held only at the head office: a split bought for both shops is refused with permission_denied.
        body.put("paid_from", "cash");
        ResponseEntity<JsonNode> bought = api.call(
                HttpMethod.POST,
                "/quick-add",
                body,
                counter + ",retail.stocktake.commit",
                "*",
                Map.of(
                        "Idempotency-Key",
                        UUID.randomUUID().toString(),
                        "X-Dev-Scopes",
                        "retail.purchase.create=" + hq));
        assertThat(bought.getStatusCode()).as("%s", bought.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(bought.getBody().get("code").asString()).isEqualTo("permission_denied");
        assertThat(scalar(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = 'Test Stool'",
                        t.tenantId()))
                .isZero();
        assertThat(scalar("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        // JUSTIFICATION-A3: the review of #1163 (finding 8) asks this case; it reuses the permissions set up above.
        // Review of #1163 (finding 8): a box left at 0 adds nothing at that shop, so its permissions are not asked.
        Map<String, Object> hqOnly = split("Test Stool", 3_000, "2", "0");
        hqOnly.put("paid_from", "cash");
        ResponseEntity<JsonNode> one = api.call(
                HttpMethod.POST,
                "/quick-add",
                hqOnly,
                counter + ",retail.stocktake.commit,retail.purchase.create",
                "*",
                Map.of(
                        "Idempotency-Key",
                        UUID.randomUUID().toString(),
                        "X-Dev-Scopes",
                        "retail.stocktake.commit=" + hq + ";retail.purchase.create=" + hq));
        assertThat(one.getStatusCode()).as("%s", one.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(stockAt(hq, productOf(one))).isEqualByComparingTo("2");
        assertThat(stockAt(br2, productOf(one))).isEqualByComparingTo("0");
    }

    @Test
    void theSameKeyNeverAddsASplitTwice() {
        Map<String, Object> body = split("Test Mat", 800, "4", "6");
        body.put("paid_from", "mobile_money");
        String key = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> first = quickAdd(body, key);
        ResponseEntity<JsonNode> again = quickAdd(body, key);
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        UUID product = productOf(first);
        assertThat(stockAt(hq, product)).isEqualByComparingTo("4");
        assertThat(stockAt(br2, product)).isEqualByComparingTo("6");
        assertThat(scalar("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
    }

    @Test
    void aSplitIsRefusedWithQtyOrBranchTwiceOrNothingAbove0() {
        Map<String, Object> body = split("Test Cup", 500, "0", "0");
        assertThat(quickAdd(body, UUID.randomUUID().toString()).getBody().toString())
                .contains("shops");
        Map<String, Object> twice = split("Test Cup", 500, "1", "1");
        twice.put("shops", List.of(Map.of("branch_id", hq, "qty", "1"), Map.of("branch_id", hq, "qty", "2")));
        assertThat(quickAdd(twice, UUID.randomUUID().toString()).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        Map<String, Object> both = split("Test Cup", 500, "1", "1");
        both.put("qty", "2");
        assertThat(quickAdd(both, UUID.randomUUID().toString()).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(scalar(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = 'Test Cup'",
                        t.tenantId()))
                .isZero();
    }

    // JUSTIFICATION-A3: the review of #1163 (must-fix 4 and 5) asks these ITs: carton, mobile money, credit, every add
    // route.
    /** What the journal of one purchase credits `systemKey` at `branch`, less its debits: what left that shop or is owed. */
    long creditedBy(String purchaseNo, String systemKey, UUID branch) {
        return scalar("""
                        SELECT coalesce(sum(l.credit - l.debit), 0) FROM journal_lines l
                          JOIN journal_entries j ON j.id = l.entry_id
                          JOIN gl_accounts a ON a.id = l.account_id
                          JOIN retail_purchases p ON p.id = j.source_id AND j.source_type = 'retail.purchase'
                         WHERE l.tenant_id = ? AND a.system_key = ? AND p.purchase_no = ? AND j.branch_id = ?
                        """, t.tenantId(), systemKey, purchaseNo, branch);
    }

    /**
     * Review of #1163, must-fix 5: each shop's paid_minor is what the journal credits that shop, and the shares add up to
     * the purchase's total and to the journal.
     */
    void eachShopsShareIsItsJournal(ResponseEntity<JsonNode> r, String systemKey) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        String purchaseNo = r.getBody().get("purchase_no").asString();
        long total = r.getBody().get("paid_minor").asLong();
        long shares = 0;
        long journal = 0;
        for (JsonNode s : r.getBody().get("shops")) {
            UUID branch = UUID.fromString(s.get("branch_id").asString());
            long share = s.get("paid_minor").asLong();
            long credited = creditedBy(purchaseNo, systemKey, branch);
            assertThat(credited).as("%s", branch).isEqualTo(share);
            shares += share;
            journal += credited;
        }
        assertThat(shares).isEqualTo(total);
        assertThat(journal).isEqualTo(total);
        assertThat(scalar(
                        "SELECT total_minor FROM retail_purchases WHERE tenant_id = ? AND purchase_no = ?",
                        t.tenantId(),
                        purchaseNo))
                .isEqualTo(total);
    }

    @Test
    void aSplitBoughtByTheCartonPaysEachShopsWholeCartonsAtTheCartonPriceAndAddsUp() {
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        assertThat(api.call(
                                HttpMethod.PUT,
                                "/settings/capabilities",
                                Map.of("units", true),
                                "core.settings.manage",
                                "*",
                                etag == null ? Map.of() : Map.of("If-Match", etag))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        UUID piece = api.unit("Piece");
        UUID carton = api.unit("Carton");
        Map<String, Object> body = split("Test Bulb Split", 4_167, "50.5", "24");
        body.put("category_id", api.category("Test Split Lights"));
        body.put("unit_id", piece);
        body.put("packs", List.of(Map.of("unit_id", carton, "factor", "24", "purpose", "both")));
        body.put("paid_from", "cash");
        body.put("paid_level_unit_id", carton);
        body.put("paid_level_cost_minor", 100_000);
        ResponseEntity<JsonNode> r = quickAdd(body, UUID.randomUUID().toString());
        eachShopsShareIsItsJournal(r, "cash_on_hand");
        // Head office: 2 cartons at 100,000 and 2.5 pieces at 4,167 (10,417.5, half up); the second shop 1 carton.
        Map<String, Long> paid = new LinkedHashMap<>();
        r.getBody()
                .get("shops")
                .forEach(s -> paid.put(
                        s.get("branch_id").asString(), s.get("paid_minor").asLong()));
        assertThat(paid).containsEntry(hq.toString(), 210_418L).containsEntry(br2.toString(), 100_000L);
    }

    @Test
    void aSplitPaidByMobileMoneyLeavesEachShopsOwnMobileMoneyAccount() {
        Map<String, Object> body = split("Test Kettle Split", 2_500, "2.5", "4");
        body.put("paid_from", "mobile_money");
        ResponseEntity<JsonNode> r = quickAdd(body, UUID.randomUUID().toString());
        eachShopsShareIsItsJournal(r, "mobile_money");
        assertThat(creditedBy(r.getBody().get("purchase_no").asString(), "cash_on_hand", hq))
                .isZero();
    }

    @Test
    void aSplitOnCreditIsOwedToTheSupplierAtEachShop() {
        UUID supplier = RetailTestSupport.id(api.post("/suppliers", Map.of("name", "Test Supplier 02"), ADMIN));
        Map<String, Object> body = split("Test Pan Split", 1_250, "3", "5");
        body.put("paid_from", "credit");
        body.put("supplier_id", supplier);
        ResponseEntity<JsonNode> r = quickAdd(body, UUID.randomUUID().toString());
        eachShopsShareIsItsJournal(r, "trade_creditors");
        assertThat(r.getBody().get("paid_minor").asLong()).isEqualTo(10_000);
    }

    @Test
    void addAnItemAndSizesNeedTheBuyingPriceToo() {
        UUID category = api.category("Test No Cost Category");
        UUID unit = api.unit("u-no-cost");
        Map<String, Object> item = new LinkedHashMap<>();
        item.put("description", "Test No Cost Item");
        item.put("category_id", category);
        item.put("unit_id", unit);
        item.put("cost_minor", 0);
        item.put("sell_minor", 900);
        ResponseEntity<JsonNode> refused = api.post("/products", item, ADMIN);
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().toString()).contains("cost_required");

        Map<String, Object> family = new LinkedHashMap<>();
        family.put("name", "Test No Cost Shirt");
        family.put("category_id", category);
        family.put("unit_id", unit);
        family.put("cost_minor", 0);
        family.put("sell_minor", 9_000);
        family.put("sizes", List.of("S", "M"));
        ResponseEntity<JsonNode> sizes = api.post("/product-families", family, ADMIN);
        assertThat(sizes.getStatusCode()).as("%s", sizes.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sizes.getBody().toString()).contains("cost_required");

        // CI on #1163: a buying price left out is the same plain cost_required, never a bean validation 400.
        item.remove("cost_minor");
        ResponseEntity<JsonNode> itemLeftOut = api.post("/products", item, ADMIN);
        assertThat(itemLeftOut.getStatusCode())
                .as("%s", itemLeftOut.getBody())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(itemLeftOut.getBody().toString()).contains("cost_required");
        family.remove("cost_minor");
        ResponseEntity<JsonNode> sizesLeftOut = api.post("/product-families", family, ADMIN);
        assertThat(sizesLeftOut.getStatusCode())
                .as("%s", sizesLeftOut.getBody())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sizesLeftOut.getBody().toString()).contains("cost_required");
        assertThat(scalar(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description LIKE 'Test No Cost%'",
                        t.tenantId()))
                .isZero();
    }

    @Test
    void theDailyProfitNamesAnItemSoldWithNoBuyingPrice() {
        // An item made before ADR-174 with no buying price, sold: the report lists it instead of costing it at 0 in
        // silence.
        UUID free = api.productWithoutCost("QA-NOCOST", 900);
        api.stockUp(hq, free, "5");
        assertThat(api.sell(hq, "cash", free, "2").getStatusCode().is2xxSuccessful())
                .isTrue();
        UUID costed = api.product("QA-COSTED", 400, 900);
        api.stockUp(hq, costed, "5");
        assertThat(api.sell(hq, "cash", costed, "1").getStatusCode().is2xxSuccessful())
                .isTrue();
        JsonNode profit = api.get("/reports/profit/daily", ADMIN).getBody();
        JsonNode listed = profit.get("sold_without_cost");
        assertThat(listed.size()).as("%s", profit).isEqualTo(1);
        assertThat(listed.get(0).get("product_id").asString()).isEqualTo(free.toString());
        assertThat(listed.get(0).get("qty").asString()).isEqualTo("2");
        assertThat(listed.get(0).get("sales_minor").asLong()).isEqualTo(1_800);
    }

    /**
     * Issue #1707: an item sold in both shops gets more in each while a sale at the shop locked last holds it there and goes on to
     * the numbering of the journal. Quick add waits for the item and has not taken the numbering for the first shop.
     */
    @Test
    void aSplitThatWaitsForAShopsStockLeavesTheJournalFree() throws Exception {
        UUID product = productOf(quickAdd(
                split("Test Kettle", 1_000, "10", "5"), UUID.randomUUID().toString()));
        List<UUID> shops = Stream.of(hq, br2).sorted().toList();
        Map<String, Object> more = new LinkedHashMap<>();
        more.put("product_id", product);
        more.put("shops", List.of(Map.of("branch_id", hq, "qty", "3"), Map.of("branch_id", br2, "qty", "3")));
        try (Connection sale = TestDatabase.ownerDataSource().getConnection()) {
            sale.setAutoCommit(false);
            HeldLocks.run(
                    sale,
                    "SELECT 1 FROM retail_stock_balances WHERE branch_id = ? AND product_id = ? FOR UPDATE",
                    shops.getLast(),
                    product);
            CompletableFuture<ResponseEntity<JsonNode>> sent = HeldLocks.sentAndWaitingFor(
                    sale, () -> quickAdd(more, UUID.randomUUID().toString()));
            HeldLocks.run(
                    sale,
                    "SELECT 1 FROM tenant_sequences WHERE tenant_id = ? AND sequence_key = 'journal_no' FOR UPDATE",
                    t.tenantId());
            sale.commit();
            ResponseEntity<JsonNode> added = sent.get(20, TimeUnit.SECONDS);
            assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.CREATED);
        }
        assertThat(stockAt(hq, product)).isEqualByComparingTo("13");
        assertThat(stockAt(br2, product)).isEqualByComparingTo("8");
    }
}
