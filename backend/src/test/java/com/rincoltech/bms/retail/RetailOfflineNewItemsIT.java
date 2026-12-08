package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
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
 * An item added on a phone with no network, then sold and bought on it before the phone is back online (issue #1055,
 * ADR-151, FR-RET-111, NFR-OFF-13). The phone gives the item a temporary id ({@code client_ref}); the sale and the delivery
 * kept offline name that id, and the phone sends them after the item. The server makes the item once under its temporary
 * id, records the sale and the delivery against the item it became, answers each again under its own key without recording
 * it twice, and refuses in plain words an entry that names a new item it has not recorded (sent too early, or its item was
 * refused). Fabricated names and amounts.
 */
class RetailOfflineNewItemsIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID category;
    UUID unit;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("offline-new-items", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        category = cb.api.category("Test Offline Category");
        unit = cb.api.unit("u-offline-1055");
    }

    /** The new item as the phone sends it, with its temporary id. */
    Map<String, Object> newItem(UUID clientRef, String name, UUID categoryId) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("description", name);
        b.put("category_id", categoryId);
        b.put("unit_id", unit);
        b.put("cost_minor", 1_000);
        b.put("sell_minor", 1_500);
        b.put("client_ref", clientRef);
        return b;
    }

    /** A cash sale kept offline of {@code qty} of {@code productId} (a temporary id or an item's own) at its price. */
    Map<String, Object> offlineSale(UUID clientSaleId, UUID productId, String qty) {
        Instant at = Instant.now().minus(Duration.ofMinutes(30));
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("payment_method", "cash");
        b.put("lines", List.of(Map.of("product_id", productId, "qty", qty, "unit_price_minor", 1_500)));
        b.put("client_sale_id", clientSaleId);
        b.put("occurred_at", at.toString());
        b.put("recorded_offline", true);
        b.put("prices_as_of", at.minus(Duration.ofHours(1)).toString());
        return b;
    }

    /** A delivery paid in cash, kept offline, of {@code qty} of {@code productId}. */
    Map<String, Object> offlineDelivery(UUID productId, String qty) {
        Instant at = Instant.now().minus(Duration.ofMinutes(40));
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", productId);
        line.put("cost_minor", 1_000);
        line.put("sell_minor", 1_500);
        line.put("qty_by_branch", List.of(Map.of("branch_id", hq, "qty", qty)));
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("purchased_on", LocalDate.now(BusinessClock.DEFAULT_ZONE).toString());
        b.put("payment_method", "cash");
        b.put("lines", List.of(line));
        b.put(
                "offline",
                Map.of(
                        "occurred_at",
                        at.toString(),
                        "online_as_of",
                        at.minus(Duration.ofHours(1)).toString()));
        return b;
    }

    long count(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    BigDecimal balance(UUID productId) {
        return TestDatabase.owner()
                .sql("SELECT qty FROM retail_stock_balances WHERE tenant_id = ? AND branch_id = ? AND product_id = ?")
                .params(t.tenantId(), hq, productId)
                .query(BigDecimal.class)
                .single();
    }

    @Test
    void FR_RET_111_aNewItemSentAgainUnderItsTemporaryIdIsMadeOnce() {
        UUID ref = UUID.randomUUID();
        ResponseEntity<JsonNode> first = cb.api.post("/products", newItem(ref, "Test Offline Soap", category), ALL);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID made = RetailTestSupport.id(first);
        assertThat(made).isNotEqualTo(ref);

        // The answer was lost and the phone sends it again, as it was: the item already made, never a second one.
        ResponseEntity<JsonNode> again = cb.api.post("/products", newItem(ref, "Test Offline Soap", category), ALL);
        assertThat(again.getStatusCode()).as("%s", again.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(RetailTestSupport.id(again)).isEqualTo(made);
        assertThat(count(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = ?",
                        t.tenantId(),
                        "Test Offline Soap"))
                .isEqualTo(1);
        assertThat(count("SELECT count(*) FROM retail_new_item_refs WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);

        // Review of #1056: sent again with another name (a Fix after a lost answer), the first item stands and the
        // difference is audited, never silent.
        ResponseEntity<JsonNode> renamed =
                cb.api.post("/products", newItem(ref, "Test Offline Soap Bar", category), ALL);
        assertThat(renamed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(RetailTestSupport.id(renamed)).isEqualTo(made);
        assertThat(count(
                        "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = ? AND entity_id = ?",
                        t.tenantId(),
                        "retail.product.client_ref_replayed",
                        made))
                .isEqualTo(1);
    }

    @Test
    void NFR_OFF_13_aDeliveryAndASaleKeptOfflineNameTheTemporaryIdAndAreRecordedOnceAgainstTheItem() {
        UUID ref = UUID.randomUUID();
        // Sent in the order they were made on the phone: the item, the delivery, then the sale.
        UUID made = RetailTestSupport.id(cb.api.post("/products", newItem(ref, "Test Offline Bulb", category), ALL));

        String deliveryKey = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> bought =
                cb.api.postKeyed("/purchases", offlineDelivery(ref, "5"), ALL, "*", deliveryKey);
        assertThat(bought.getStatusCode()).as("%s", bought.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(bought.getBody().get("lines").get(0).get("product_id").asString())
                .isEqualTo(made.toString());

        UUID clientSaleId = UUID.randomUUID();
        String saleKey = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> sold =
                cb.api.postKeyed("/sales", offlineSale(clientSaleId, ref, "2"), ALL, "*", saleKey);
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sold.getBody().get("lines").get(0).get("product_id").asString())
                .isEqualTo(made.toString());

        // A lost answer: each is sent again under its own key, still naming the temporary id, and is recorded once.
        ResponseEntity<JsonNode> boughtAgain =
                cb.api.postKeyed("/purchases", offlineDelivery(ref, "5"), ALL, "*", deliveryKey);
        assertThat(boughtAgain.getStatusCode().is2xxSuccessful())
                .as("%s", boughtAgain.getBody())
                .isTrue();
        assertThat(RetailTestSupport.id(boughtAgain)).isEqualTo(RetailTestSupport.id(bought));
        ResponseEntity<JsonNode> soldAgain =
                cb.api.postKeyed("/sales", offlineSale(clientSaleId, ref, "2"), ALL, "*", saleKey);
        assertThat(soldAgain.getStatusCode()).as("%s", soldAgain.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(soldAgain.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(RetailTestSupport.id(soldAgain)).isEqualTo(RetailTestSupport.id(sold));

        assertThat(count("SELECT count(*) FROM retail_sales WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        assertThat(balance(made)).isEqualByComparingTo("3");
        // Review of #1056: sold at its own price after its delivery, the sale of a new item carries no clash.
        assertThat(sold.getBody().get("device").get("clashes")).isEmpty();
    }

    @Test
    void NFR_OFF_13_aSaleSentBeforeItsNewItemIsRefusedInPlainWordsAndRecordedOnceTheItemArrives() {
        UUID ref = UUID.randomUUID();
        UUID clientSaleId = UUID.randomUUID();
        String saleKey = UUID.randomUUID().toString();

        ResponseEntity<JsonNode> early =
                cb.api.postKeyed("/sales", offlineSale(clientSaleId, ref, "1"), ALL, "*", saleKey);
        assertThat(early.getStatusCode()).as("%s", early.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(early.getBody().toString()).contains("new_item_not_recorded", "added on the phone");
        assertThat(count("SELECT count(*) FROM retail_sales WHERE tenant_id = ?", t.tenantId()))
                .isZero();

        // The order is put right: the item, then the same sale under the same key, which nothing was kept for.
        UUID made = RetailTestSupport.id(cb.api.post("/products", newItem(ref, "Test Offline Rope", category), ALL));
        ResponseEntity<JsonNode> sold =
                cb.api.postKeyed("/sales", offlineSale(clientSaleId, ref, "1"), ALL, "*", saleKey);
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sold.getBody().get("lines").get(0).get("product_id").asString())
                .isEqualTo(made.toString());
    }

    @Test
    void NFR_OFF_13_whenTheNewItemIsRefusedTheSaleAndTheDeliveryThatUseItSaySo() {
        UUID ref = UUID.randomUUID();
        // The item is refused: its category is not one of the business's.
        ResponseEntity<JsonNode> refused =
                cb.api.post("/products", newItem(ref, "Test Offline Lamp", UUID.randomUUID()), ALL);
        assertThat(refused.getStatusCode().is4xxClientError())
                .as("%s", refused.getBody())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_new_item_refs WHERE tenant_id = ?", t.tenantId()))
                .isZero();

        ResponseEntity<JsonNode> sale = cb.api.postKeyed(
                "/sales",
                offlineSale(UUID.randomUUID(), ref, "1"),
                ALL,
                "*",
                UUID.randomUUID().toString());
        assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sale.getBody().toString()).contains("new_item_not_recorded");
        ResponseEntity<JsonNode> delivery = cb.api.postKeyed(
                "/purchases",
                offlineDelivery(ref, "1"),
                ALL,
                "*",
                UUID.randomUUID().toString());
        assertThat(delivery.getStatusCode()).as("%s", delivery.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(delivery.getBody().toString()).contains("new_item_not_recorded");
        assertThat(count("SELECT count(*) FROM retail_sales WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    @Test
    void aTemporaryIdOfAnotherBusinessNamesNothingHere() {
        UUID ref = UUID.randomUUID();
        TestDatabase.Fixture other = TestDatabase.tenant("offline-new-items-b", false, true);
        CashbookTestSupport theirs = new CashbookTestSupport(http, other);
        Map<String, Object> item = newItem(ref, "Test Offline Cup", theirs.api.category("Test Other Category"));
        item.put("unit_id", theirs.api.unit("u-offline-other"));
        assertThat(theirs.api.post("/products", item, ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        ResponseEntity<JsonNode> sale = cb.api.postKeyed(
                "/sales",
                offlineSale(UUID.randomUUID(), ref, "1"),
                ALL,
                "*",
                UUID.randomUUID().toString());
        assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(sale.getBody().toString()).contains("new_item_not_recorded");
    }

    /**
     * Review of #1056, must-fix 2: a sale sent online (not recorded offline) that names a new item the server has not made is
     * refused and records nothing; once the item is made, the same online sale is recorded against it.
     */
    @Test
    void NFR_OFF_13_anOnlineSaleNamingANewItemNotSentYetIsRefusedAndRecordsNothing() {
        UUID ref = UUID.randomUUID();
        Map<String, Object> online = new LinkedHashMap<>();
        online.put("branch_id", hq);
        online.put("payment_method", "cash");
        online.put("lines", List.of(Map.of("product_id", ref, "qty", "1")));
        ResponseEntity<JsonNode> early =
                cb.api.postKeyed("/sales", online, ALL, "*", UUID.randomUUID().toString());
        assertThat(early.getStatusCode()).as("%s", early.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        // Review of #1056: online too, in the words that say why.
        assertThat(early.getBody().toString()).contains("new_item_not_recorded", "added on the phone");
        assertThat(count("SELECT count(*) FROM retail_sales WHERE tenant_id = ?", t.tenantId()))
                .isZero();

        UUID made = RetailTestSupport.id(cb.api.post("/products", newItem(ref, "Test Offline Cloth", category), ALL));
        cb.api.stockUp(hq, made, "4");
        ResponseEntity<JsonNode> sold =
                cb.api.postKeyed("/sales", online, ALL, "*", UUID.randomUUID().toString());
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sold.getBody().get("lines").get(0).get("product_id").asString())
                .isEqualTo(made.toString());
    }

    /**
     * Review of #1056, should-fix 4: a refusal reported for a sale of a new item, whose request still names the temporary id,
     * is closed by the sale recorded against the real item, never left open for a manager.
     */
    @Test
    void NFR_OFF_13_aReportedRefusalOfASaleOfANewItemIsClosedByTheRecordedSale() {
        UUID ref = UUID.randomUUID();
        UUID made = RetailTestSupport.id(cb.api.post("/products", newItem(ref, "Test Offline Brush", category), ALL));
        cb.api.stockUp(hq, made, "4");
        UUID client = UUID.randomUUID();
        Map<String, Object> request = offlineSale(client, ref, "1");
        ResponseEntity<JsonNode> sold =
                cb.api.postKeyed("/sales", request, ALL, "*", UUID.randomUUID().toString());
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);

        Map<String, Object> report = new LinkedHashMap<>();
        report.put("client_sale_id", client);
        report.put("branch_id", hq);
        report.put("occurred_at", request.get("occurred_at"));
        report.put("payment_method", "cash");
        report.put("total_minor", 1_500);
        report.put("request", request);
        report.put("code", "period_closed");
        report.put("message", "The period is closed.");
        ResponseEntity<JsonNode> reported = cb.api.post("/offline-failures", report, ALL);
        assertThat(reported.getStatusCode()).as("%s", reported.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(reported.getBody().get("status").asString()).isEqualTo("recorded");
        assertThat(reported.getBody().get("sale_id").asString())
                .isEqualTo(RetailTestSupport.id(sold).toString());
    }

    /**
     * Review of #1056, must-fix 1, as carried out by ADR-154 (issue #1055, last slice): a stock move now resolves a temporary
     * id too, so a move naming an item made under it moves that item; an id unknown as either is refused by the route's own
     * check, and nothing is moved.
     */
    @Test
    void aStockMoveResolvesATemporaryIdAndRefusesAnUnknownOne() {
        UUID ref = UUID.randomUUID();
        UUID made = RetailTestSupport.id(cb.api.post("/products", newItem(ref, "Test Offline Pail", category), ALL));
        cb.api.stockUp(hq, made, "4");
        Map<String, Object> move = new LinkedHashMap<>();
        move.put("from_branch_id", hq);
        move.put("to_branch_id", t.secondBranch());
        move.put("lines", List.of(Map.of("product_id", ref, "qty", "1")));
        ResponseEntity<JsonNode> moved =
                cb.api.postKeyed("/transfers", move, ALL, "*", UUID.randomUUID().toString());
        assertThat(moved.getStatusCode()).as("%s", moved.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(balance(made)).isEqualByComparingTo("3");
        move.put("lines", List.of(Map.of("product_id", UUID.randomUUID(), "qty", "1")));
        ResponseEntity<JsonNode> unknown =
                cb.api.postKeyed("/transfers", move, ALL, "*", UUID.randomUUID().toString());
        assertThat(unknown.getStatusCode().is4xxClientError())
                .as("%s", unknown.getBody())
                .isTrue();
        assertThat(balance(made)).isEqualByComparingTo("3");
    }

    /**
     * Review of #1056: a temporary id that is an item's own id is refused, so it can never send that item's sales to a new
     * one; the item is still sold as itself.
     */
    @Test
    void aTemporaryIdThatIsAnItemsOwnIdIsRefusedAndTheItemStaysItself() {
        UUID existing = RetailTestSupport.id(
                cb.api.post("/products", newItem(UUID.randomUUID(), "Test Offline Jug", category), ALL));
        ResponseEntity<JsonNode> hijack =
                cb.api.post("/products", newItem(existing, "Test Offline Bowl", category), ALL);
        assertThat(hijack.getStatusCode()).as("%s", hijack.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(hijack.getBody().toString()).contains("client_ref_is_an_item");
        assertThat(count(
                        "SELECT count(*) FROM retail_new_item_refs WHERE tenant_id = ? AND client_ref = ?",
                        t.tenantId(),
                        existing))
                .isZero();
        cb.api.stockUp(hq, existing, "3");
        ResponseEntity<JsonNode> sold = cb.api.sell(hq, "cash", existing, "1");
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sold.getBody().get("lines").get(0).get("product_id").asString())
                .isEqualTo(existing.toString());
    }
}
