package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import com.rincoltech.bms.retail.catalogue.RetailCatalogue;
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
 * A category, a unit, a beneficiary, a supplier and a customer added on a phone with no network, and the items, Quick add,
 * expenses, deliveries and sales made after them on the same phone (issue #1055, ADR-153, FR-RET-113, NFR-OFF-15). The phone
 * gives each new record a temporary id ({@code client_ref}) and sends what names it after it. The server makes each record
 * once under its temporary id, records what names it against the record it became, answers each entry again under its own
 * key without recording it twice, and records nothing for an entry whose record it has not made (sent too early, or the
 * record was refused). Fabricated names and amounts.
 */
class RetailOfflineNewRecordsIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("offline-new-records", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
    }

    /** The offline block of an entry made an hour ago, last online an hour before that. */
    static Map<String, Object> offline() {
        Instant at = Instant.now().minus(Duration.ofHours(1));
        return Map.of(
                "occurred_at",
                at.toString(),
                "online_as_of",
                at.minus(Duration.ofHours(1)).toString());
    }

    static Map<String, Object> body(Object... pairs) {
        Map<String, Object> b = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            b.put((String) pairs[i], pairs[i + 1]);
        }
        return b;
    }

    long count(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    UUID one(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(UUID.class).single();
    }

    ResponseEntity<JsonNode> post(String path, Map<String, Object> b) {
        return cb.api.post(path, b, ALL);
    }

    ResponseEntity<JsonNode> keyed(String path, Map<String, Object> b, String key) {
        return cb.api.postKeyed(path, b, ALL, "*", key);
    }

    /** An expense kept offline for 5,000 to {@code party} (a temporary id or a party's own). */
    Map<String, Object> offlineExpense(UUID[] categoryItem, UUID party) {
        return body(
                "branch_id",
                hq,
                "category_id",
                categoryItem[0],
                "item_id",
                categoryItem[1],
                "party_id",
                party,
                "amount_minor",
                5_000,
                "offline",
                offline());
    }

    /** A cash delivery kept offline of 4 of {@code product} from {@code supplier}. */
    Map<String, Object> offlineDelivery(UUID supplier, UUID product) {
        Map<String, Object> line = body(
                "product_id",
                product,
                "cost_minor",
                1_000,
                "sell_minor",
                1_500,
                "qty_by_branch",
                List.of(Map.of("branch_id", hq, "qty", "4")));
        return body(
                "supplier_id",
                supplier,
                "purchased_on",
                LocalDate.now(BusinessClock.DEFAULT_ZONE).toString(),
                "payment_method",
                "cash",
                "lines",
                List.of(line),
                "offline",
                offline());
    }

    /** A cash sale kept offline of 1 of {@code product} to {@code customer}. */
    Map<String, Object> offlineSale(UUID clientSaleId, UUID customer, UUID product) {
        Instant at = Instant.now().minus(Duration.ofMinutes(30));
        return body(
                "branch_id",
                hq,
                "payment_method",
                "cash",
                "customer_id",
                customer,
                "lines",
                List.of(Map.of("product_id", product, "qty", "1", "unit_price_minor", 1_500)),
                "client_sale_id",
                clientSaleId,
                "occurred_at",
                at.toString(),
                "recorded_offline",
                true,
                "prices_as_of",
                at.minus(Duration.ofHours(1)).toString());
    }

    @Test
    void FR_RET_113_eachKindOfRecordSentAgainUnderItsTemporaryIdIsMadeOnce() {
        Map<String, Map<String, Object>> adds = new LinkedHashMap<>();
        adds.put("/categories", body("name", "Test Offline Shelf", "client_ref", UUID.randomUUID()));
        adds.put("/units", body("name", "u-off-tray", "client_ref", UUID.randomUUID()));
        adds.put(
                "/cash-parties", body("name", "Test Offline Porter", "kind", "other", "client_ref", UUID.randomUUID()));
        adds.put("/suppliers", body("name", "Test Offline Wholesaler", "client_ref", UUID.randomUUID()));
        adds.put("/customers", body("name", "Test Offline Buyer", "client_ref", UUID.randomUUID()));
        for (var add : adds.entrySet()) {
            ResponseEntity<JsonNode> first = post(add.getKey(), add.getValue());
            assertThat(first.getStatusCode())
                    .as("%s %s", add.getKey(), first.getBody())
                    .isEqualTo(HttpStatus.CREATED);
            UUID made = RetailTestSupport.id(first);
            assertThat(made).isNotEqualTo(add.getValue().get("client_ref"));
            // The answer was lost and the phone sends it again, as it was: the record already made, never a second.
            ResponseEntity<JsonNode> again = post(add.getKey(), add.getValue());
            assertThat(again.getStatusCode())
                    .as("%s %s", add.getKey(), again.getBody())
                    .isEqualTo(HttpStatus.OK);
            assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
            assertThat(RetailTestSupport.id(again)).isEqualTo(made);
        }
        assertThat(count("SELECT count(*) FROM retail_new_record_refs WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(5);
        assertThat(count(
                        "SELECT count(*) FROM retail_suppliers WHERE tenant_id = ? AND name = ?",
                        t.tenantId(),
                        "Test Offline Wholesaler"))
                .isEqualTo(1);
        assertThat(count(
                        "SELECT count(*) FROM retail_customers WHERE tenant_id = ? AND name = ?",
                        t.tenantId(),
                        "Test Offline Buyer"))
                .isEqualTo(1);
    }

    @Test
    void NFR_OFF_15_anItemAndAQuickAddInANewCategoryAndUnitAreMadeInTheRecordsTheyBecame() {
        UUID categoryRef = UUID.randomUUID();
        UUID unitRef = UUID.randomUUID();
        // Sent in the order made on the phone: the category, the unit, then the items that name them.
        UUID category = RetailTestSupport.id(
                post("/categories", body("name", "Test Offline Ropes", "client_ref", categoryRef)));
        UUID unit = RetailTestSupport.id(post("/units", body("name", "u-off-coil", "client_ref", unitRef)));

        ResponseEntity<JsonNode> item = post(
                "/products",
                body(
                        "description",
                        "Test Offline Sisal Rope",
                        "category_id",
                        categoryRef,
                        "unit_id",
                        unitRef,
                        "cost_minor",
                        1_000,
                        "sell_minor",
                        1_500,
                        "client_ref",
                        UUID.randomUUID()));
        assertThat(item.getStatusCode()).as("%s", item.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(item.getBody().get("category_id").asString()).isEqualTo(category.toString());
        assertThat(item.getBody().get("unit_id").asString()).isEqualTo(unit.toString());

        // Quick add kept offline: its own key and a temporary id for its new item, in the new category.
        UUID quickRef = UUID.randomUUID();
        String quickKey = UUID.randomUUID().toString();
        Map<String, Object> quick = body(
                "description",
                "Test Offline Nylon Rope",
                "category_id",
                categoryRef,
                "unit_id",
                unitRef,
                "sell_minor",
                2_000,
                "cost_minor",
                1_200,
                "qty",
                "3",
                "branch_id",
                hq,
                "client_ref",
                quickRef);
        ResponseEntity<JsonNode> added = keyed("/quick-add", quick, quickKey);
        assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID quickItem = UUID.fromString(added.getBody().get("product_id").asString());
        assertThat(one("SELECT category_id FROM retail_products WHERE id = ?", quickItem))
                .isEqualTo(category);
        // Sent again under its key (a lost answer): one item, its stock added once.
        ResponseEntity<JsonNode> again = keyed("/quick-add", quick, quickKey);
        assertThat(again.getStatusCode().is2xxSuccessful())
                .as("%s", again.getBody())
                .isTrue();
        assertThat(count(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = ?",
                        t.tenantId(),
                        "Test Offline Nylon Rope"))
                .isEqualTo(1);
        // A sale kept offline names the Quick add item by its temporary id and is recorded against it.
        ResponseEntity<JsonNode> sold = keyed(
                "/sales",
                offlineSale(UUID.randomUUID(), null, quickRef),
                UUID.randomUUID().toString());
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sold.getBody().get("lines").get(0).get("product_id").asString())
                .isEqualTo(quickItem.toString());
    }

    @Test
    void NFR_OFF_15_anExpenseADeliveryAndASaleKeptOfflineNameNewRecordsAndAreRecordedOnceAgainstThem() {
        UUID partyRef = UUID.randomUUID();
        UUID supplierRef = UUID.randomUUID();
        UUID customerRef = UUID.randomUUID();
        UUID itemRef = UUID.randomUUID();
        UUID[] expenseItem = cb.categoryWithItem("Test Offline Transport", "Test Offline Porterage", false);
        UUID category = cb.api.category("Test Offline Goods");
        UUID unit = cb.api.unit("u-off-1055b");

        UUID party = RetailTestSupport.id(
                post("/cash-parties", body("name", "Test Offline Carrier", "kind", "other", "client_ref", partyRef)));
        UUID supplier =
                RetailTestSupport.id(post("/suppliers", body("name", "Test Offline Depot", "client_ref", supplierRef)));
        UUID customer = RetailTestSupport.id(
                post("/customers", body("name", "Test Offline Client", "client_ref", customerRef)));
        UUID item = RetailTestSupport.id(post(
                "/products",
                body(
                        "description",
                        "Test Offline Basin",
                        "category_id",
                        category,
                        "unit_id",
                        unit,
                        "cost_minor",
                        1_000,
                        "sell_minor",
                        1_500,
                        "client_ref",
                        itemRef)));

        String expenseKey = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> spent = keyed("/expenses", offlineExpense(expenseItem, partyRef), expenseKey);
        assertThat(spent.getStatusCode()).as("%s", spent.getBody()).isEqualTo(HttpStatus.CREATED);
        String deliveryKey = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> bought = keyed("/purchases", offlineDelivery(supplierRef, itemRef), deliveryKey);
        assertThat(bought.getStatusCode()).as("%s", bought.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(bought.getBody().get("supplier_id").asString()).isEqualTo(supplier.toString());
        UUID clientSaleId = UUID.randomUUID();
        String saleKey = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> sold = keyed("/sales", offlineSale(clientSaleId, customerRef, itemRef), saleKey);
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sold.getBody().get("customer_id").asString()).isEqualTo(customer.toString());

        // A lost answer: each sent again under its own key, still naming the temporary ids, is recorded once.
        assertThat(keyed("/expenses", offlineExpense(expenseItem, partyRef), expenseKey)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        assertThat(keyed("/purchases", offlineDelivery(supplierRef, itemRef), deliveryKey)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        assertThat(keyed("/sales", offlineSale(clientSaleId, customerRef, itemRef), saleKey)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_expenses WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        assertThat(one("SELECT party_id FROM retail_expenses WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(party);
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        assertThat(count("SELECT count(*) FROM retail_sales WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        assertThat(one("SELECT customer_id FROM retail_sales WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(customer);
        assertThat(one("SELECT product_id FROM retail_sale_lines WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(item);
    }

    @Test
    void NFR_OFF_15_anAdvanceToANewPartyKeptOfflineIsRecordedAgainstIt() {
        UUID partyRef = UUID.randomUUID();
        UUID party = RetailTestSupport.id(
                post("/cash-parties", body("name", "Test Offline Owner", "kind", "owner", "client_ref", partyRef)));
        ResponseEntity<JsonNode> advanced = keyed(
                "/advances",
                body("branch_id", hq, "party_id", partyRef, "principal_minor", 20_000, "offline", offline()),
                UUID.randomUUID().toString());
        assertThat(advanced.getStatusCode()).as("%s", advanced.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(advanced.getBody().get("party_id").asString()).isEqualTo(party.toString());
    }

    @Test
    void NFR_OFF_15_anExpenseSentBeforeItsBeneficiaryRecordsNothingAndIsTakenUnderTheSameKeyOnceItArrives() {
        UUID partyRef = UUID.randomUUID();
        UUID[] expenseItem = cb.categoryWithItem("Test Offline Fuel", "Test Offline Petrol", false);
        String key = UUID.randomUUID().toString();

        ResponseEntity<JsonNode> early = keyed("/expenses", offlineExpense(expenseItem, partyRef), key);
        assertThat(early.getStatusCode().is4xxClientError())
                .as("%s", early.getBody())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_expenses WHERE tenant_id = ?", t.tenantId()))
                .isZero();

        // The order is put right: the beneficiary, then the same expense under the same key, which nothing was kept
        // for.
        UUID party = RetailTestSupport.id(
                post("/cash-parties", body("name", "Test Offline Driver", "kind", "other", "client_ref", partyRef)));
        ResponseEntity<JsonNode> spent = keyed("/expenses", offlineExpense(expenseItem, partyRef), key);
        assertThat(spent.getStatusCode()).as("%s", spent.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(one("SELECT party_id FROM retail_expenses WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(party);
    }

    @Test
    void NFR_OFF_15_whenANewSupplierIsRefusedTheDeliveryThatNamesItRecordsNothing() {
        UUID supplierRef = UUID.randomUUID();
        UUID product = cb.api.product("OFFN-0001", 1_000, 1_500);
        // The supplier is refused: a name another supplier has.
        post("/suppliers", body("name", "Test Offline Same Name"));
        ResponseEntity<JsonNode> refused =
                post("/suppliers", body("name", "Test Offline Same Name", "client_ref", supplierRef));
        assertThat(refused.getStatusCode().is4xxClientError())
                .as("%s", refused.getBody())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_new_record_refs WHERE tenant_id = ?", t.tenantId()))
                .isZero();

        ResponseEntity<JsonNode> delivery = keyed(
                "/purchases",
                offlineDelivery(supplierRef, product),
                UUID.randomUUID().toString());
        assertThat(delivery.getStatusCode().is4xxClientError())
                .as("%s", delivery.getBody())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    @Test
    void aTemporaryIdThatIsARecordsOwnIdOrAnotherKindsIsRefused() {
        UUID supplier = RetailTestSupport.id(post("/suppliers", body("name", "Test Offline Real Supplier")));
        ResponseEntity<JsonNode> hijack =
                post("/suppliers", body("name", "Test Offline Other Supplier", "client_ref", supplier));
        assertThat(hijack.getStatusCode()).as("%s", hijack.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(hijack.getBody().toString()).contains("client_ref_taken");

        UUID ref = UUID.randomUUID();
        assertThat(post("/customers", body("name", "Test Offline Shared Ref", "client_ref", ref))
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> otherKind =
                post("/suppliers", body("name", "Test Offline Shared Ref", "client_ref", ref));
        assertThat(otherKind.getStatusCode()).as("%s", otherKind.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(otherKind.getBody().toString()).contains("client_ref_taken");
    }

    @Test
    void aTemporaryIdOfAnotherBusinessNamesNothingHere() {
        UUID ref = UUID.randomUUID();
        TestDatabase.Fixture other = TestDatabase.tenant("offline-new-records-b", false, true);
        CashbookTestSupport theirs = new CashbookTestSupport(http, other);
        assertThat(theirs.api
                        .post("/suppliers", body("name", "Test Offline Their Supplier", "client_ref", ref), ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        UUID product = cb.api.product("OFFS-0001", 1_000, 1_500);
        ResponseEntity<JsonNode> delivery = keyed(
                "/purchases", offlineDelivery(ref, product), UUID.randomUUID().toString());
        assertThat(delivery.getStatusCode().is4xxClientError())
                .as("%s", delivery.getBody())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    /** The offline block of an entry made {@code hoursAgo} hours ago, last online an hour before. */
    static Map<String, Object> offlineHoursAgo(long hoursAgo) {
        Instant at = Instant.now().minus(Duration.ofHours(hoursAgo));
        return Map.of(
                "occurred_at",
                at.toString(),
                "online_as_of",
                at.minus(Duration.ofHours(1)).toString());
    }

    /**
     * Review of #1058, must-fix 2: a Quick add kept on the phone dates its opening stock the day it was made, never the day it
     * arrived; sent first online with no answer and again from the phone with its offline block, it is one Quick add.
     */
    @Test
    void NFR_OFF_15_aQuickAddKeptOfflineDatesItsOpeningStockTheDayItWasMadeAndIsOneUnderItsKey() {
        UUID category = cb.api.category("Test Offline Pails");
        String key = UUID.randomUUID().toString();
        Map<String, Object> online = body(
                "description",
                "Test Offline Pail 1058",
                "category_id",
                category,
                "sell_minor",
                2_500,
                "cost_minor",
                1_500,
                "qty",
                "6",
                "branch_id",
                hq,
                "client_ref",
                UUID.randomUUID());
        Map<String, Object> kept = new LinkedHashMap<>(online);
        Map<String, Object> offline = offlineHoursAgo(26);
        kept.put("offline", offline);
        ResponseEntity<JsonNode> added = keyed("/quick-add", kept, key);
        assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID item = UUID.fromString(added.getBody().get("product_id").asString());
        // From the time sent: a second look at the clock may be a day on (issue #1627).
        LocalDate made =
                LocalDate.ofInstant(Instant.parse(offline.get("occurred_at").toString()), BusinessClock.DEFAULT_ZONE);
        assertThat(TestDatabase.owner()
                        .sql("SELECT business_date FROM retail_stock_movements WHERE tenant_id = ? AND product_id = ?")
                        .params(t.tenantId(), item)
                        .query(LocalDate.class)
                        .single())
                .isEqualTo(made);
        // The same request without its offline block (the first online try, whose answer was lost) is the same Quick
        // add.
        ResponseEntity<JsonNode> again = keyed("/quick-add", online, key);
        assertThat(again.getStatusCode().is2xxSuccessful())
                .as("%s", again.getBody())
                .isTrue();
        assertThat(count(
                        "SELECT count(*) FROM retail_stock_movements WHERE tenant_id = ? AND product_id = ?",
                        t.tenantId(),
                        item))
                .isEqualTo(1);
    }

    // JUSTIFICATION-A3: the review of #1163 asks that only a Quick add kept before ADR-174 skips the buying price; one
    // test.
    /**
     * Issue #1161 (ADR-174), review of #1163 (findings 3 and 5): a Quick add kept on a phone by a build from before every add
     * needed a buying price (an offline block without {@code rules}) is taken without one; one kept by a build that writes
     * {@code rules} 2 is refused with cost_required and nothing is made. The marker is the block, never a calendar date, so
     * the times here are an hour ago on the clock the server reads and the test never expires.
     */
    @Test
    void NFR_OFF_15_onlyAQuickAddKeptBeforeTheRuleIsTakenWithoutItsBuyingPrice() {
        Instant made = Instant.now().minus(Duration.ofHours(1));
        Map<String, Object> kept = body(
                "description",
                "Test Offline Old Pail",
                "sell_minor",
                2_500,
                "qty",
                "2",
                "branch_id",
                hq,
                "offline",
                Map.of(
                        "occurred_at",
                        made.toString(),
                        "online_as_of",
                        made.minus(Duration.ofHours(1)).toString()));
        ResponseEntity<JsonNode> old =
                keyed("/quick-add", kept, UUID.randomUUID().toString());
        assertThat(old.getStatusCode()).as("%s", old.getBody()).isEqualTo(HttpStatus.CREATED);
        // The catalogue that makes the item reads the same marker as Quick add, so the item is made as it was kept.
        assertThat(count(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = ? AND cost_minor = 0",
                        t.tenantId(),
                        "Test Offline Old Pail"))
                .isEqualTo(1);

        Map<String, Object> late = body(
                "description",
                "Test Offline New Pail",
                "sell_minor",
                2_500,
                "qty",
                "2",
                "branch_id",
                hq,
                "offline",
                Map.of(
                        "occurred_at",
                        made.toString(),
                        "online_as_of",
                        made.minus(Duration.ofHours(1)).toString(),
                        "rules",
                        RetailCatalogue.COST_RULES));
        ResponseEntity<JsonNode> refused =
                keyed("/quick-add", late, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().toString()).contains("cost_required");
        assertThat(count(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = ?",
                        t.tenantId(),
                        "Test Offline New Pail"))
                .isZero();
    }

    // JUSTIFICATION-A3: the review of #1163 (finding 4) asks for a test that a temporary id no longer skips the price.
    /**
     * Issue #1161 (ADR-174), review of #1163 (finding 4): a temporary id is no marker of an old build. An item sent with a
     * fresh client_ref and no buying price is refused with cost_required, whatever the date, and nothing is made.
     */
    @Test
    void NFR_OFF_15_anItemWithATemporaryIdStillNeedsItsBuyingPrice() {
        UUID category = RetailTestSupport.id(post("/categories", body("name", "Test Offline Buckets")));
        UUID unit = RetailTestSupport.id(post("/units", body("name", "u-off-bucket")));
        ResponseEntity<JsonNode> refused = post(
                "/products",
                body(
                        "description",
                        "Test Offline Free Bucket",
                        "category_id",
                        category,
                        "unit_id",
                        unit,
                        "sell_minor",
                        1_500,
                        "client_ref",
                        UUID.randomUUID()));
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().toString()).contains("cost_required");
        assertThat(count(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = ?",
                        t.tenantId(),
                        "Test Offline Free Bucket"))
                .isZero();
    }

    /** Review of #1058, must-fix 1: money leaves a till only online, so a Quick add kept offline never pays from one. */
    @Test
    void NFR_OFF_15_aQuickAddKeptOfflineThatPaysFromTheTillIsRefusedAndRecordsNothing() {
        Map<String, Object> paying = body(
                "description",
                "Test Offline Paid Pail",
                "sell_minor",
                2_500,
                "cost_minor",
                1_500,
                "qty",
                "2",
                "branch_id",
                hq,
                "paid_from",
                "cash",
                "offline",
                offlineHoursAgo(2));
        ResponseEntity<JsonNode> refused =
                keyed("/quick-add", paying, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().toString()).contains("offline_paid_from");
        assertThat(count(
                        "SELECT count(*) FROM retail_products WHERE tenant_id = ? AND description = ?",
                        t.tenantId(),
                        "Test Offline Paid Pail"))
                .isZero();
    }

    /**
     * Review of #1058, nice-to-have 6: a refusal reported for a sale to a customer added on the phone, whose request still
     * names the temporary id, is closed by the sale recorded against the real customer.
     */
    @Test
    void NFR_OFF_15_aReportedRefusalOfASaleToANewCustomerIsClosedByTheRecordedSale() {
        UUID customerRef = UUID.randomUUID();
        post("/customers", body("name", "Test Offline Reported Buyer", "client_ref", customerRef));
        UUID product = cb.api.product("OFFR-0001", 1_000, 1_500);
        cb.api.stockUp(hq, product, "4");
        UUID client = UUID.randomUUID();
        Map<String, Object> request = offlineSale(client, customerRef, product);
        ResponseEntity<JsonNode> sold =
                keyed("/sales", request, UUID.randomUUID().toString());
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
        ResponseEntity<JsonNode> reported = post("/offline-failures", report);
        assertThat(reported.getStatusCode()).as("%s", reported.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(reported.getBody().get("status").asString()).isEqualTo("recorded");
    }
}
