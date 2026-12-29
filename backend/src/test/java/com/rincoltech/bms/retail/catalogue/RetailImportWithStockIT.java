package com.rincoltech.bms.retail.catalogue;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.HeldLocks;
import com.rincoltech.bms.testsupport.KeyOwnership;
import java.math.BigDecimal;
import java.sql.Connection;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Add many items through Import items (issue #870, ADR-101 amendment of 6 Nov 2026, FR-RET-93): a {@code qty} column is how
 * many of each item there are now at the chosen shop, added as one opening movement per row through Quick add's own path, in
 * the import's transaction; {@code stock_only} adds the quantity to the item already in the list; an apply with stock runs
 * once per Idempotency-Key and answers only its maker; a comma used as a decimal point is refused; selling below buying is a
 * warning; a list kept on the phone offline is dated the day it was made. Every name, price and quantity is fabricated.
 */
class RetailImportWithStockIT extends IntegrationTest {

    static final ZoneId ZONE = BusinessClock.DEFAULT_ZONE;
    static final String HEADER = "description,category,unit,qty,cost_price,sell_price";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID hq;
    UUID br2;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-imp-stock", false, true);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        br2 = t.secondBranch();
    }

    static Map<String, Object> body(String csv, UUID branch) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("csv", csv);
        b.put("branch_id", branch);
        return b;
    }

    ResponseEntity<JsonNode> check(String csv, UUID branch) {
        return api.post("/products/import?dry_run=true", body(csv, branch), ADMIN);
    }

    ResponseEntity<JsonNode> apply(Map<String, Object> body, String perms, String key) {
        return api.postKeyed("/products/import?dry_run=false", body, perms, "*", key);
    }

    ResponseEntity<JsonNode> apply(String csv, UUID branch) {
        return apply(body(csv, branch), ADMIN, UUID.randomUUID().toString());
    }

    long scalar(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    long products() {
        return scalar("SELECT count(*) FROM retail_products WHERE tenant_id = ?", t.tenantId());
    }

    long openings() {
        return scalar(
                "SELECT count(*) FROM retail_stock_movements WHERE tenant_id = ? AND kind = 'opening'"
                        + " AND source_type = 'retail.quick_add' AND note = 'Import items'",
                t.tenantId());
    }

    UUID productNamed(String name) {
        return TestDatabase.owner()
                .sql("SELECT id FROM retail_products WHERE tenant_id = ? AND description = ?")
                .params(t.tenantId(), name)
                .query(UUID.class)
                .single();
    }

    BigDecimal stockAt(UUID branch, UUID product) {
        return TestDatabase.owner()
                .sql("SELECT coalesce(sum(qty), 0) FROM retail_stock_balances WHERE branch_id = ? AND product_id = ?")
                .params(branch, product)
                .query(BigDecimal.class)
                .single();
    }

    @Test
    void eachRowsQuantityIsOpeningStockAtTheChosenShopOnly() {
        String csv = HEADER
                + "\nTest Soda 300ml,Test Drinks,Piece,24,1000,1500\nTest Bar Soap,Test Cleaning,Piece,10,2000,2500"
                + "\nTest Candle,Test Cleaning,Piece,,300,500\n";
        ResponseEntity<JsonNode> checked = check(csv, br2);
        assertThat(checked.getStatusCode()).as("%s", checked.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(checked.getBody().get("added").asInt()).isEqualTo(3);
        assertThat(checked.getBody().get("rows").get(0).get("qty").asString()).isEqualTo("24");
        // A check saves nothing.
        assertThat(products()).isZero();

        ResponseEntity<JsonNode> r = apply(csv, br2);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("branch_id").asString()).isEqualTo(br2.toString());
        assertThat(stockAt(br2, productNamed("Test Soda 300ml"))).isEqualByComparingTo("24");
        assertThat(stockAt(br2, productNamed("Test Bar Soap"))).isEqualByComparingTo("10");
        assertThat(stockAt(hq, productNamed("Test Soda 300ml"))).isEqualByComparingTo("0");
        assertThat(stockAt(br2, productNamed("Test Candle"))).isEqualByComparingTo("0");
        // One opening movement per row with a quantity, through Quick add's opening stock.
        assertThat(openings()).isEqualTo(2);
    }

    @Test
    void anApplyWithStockNeedsItsKeyAndTheSameKeyAddsNothingTwice() {
        String csv = HEADER + "\nTest Replay Salt,Test Food,Piece,12,300,500\n";
        ResponseEntity<JsonNode> noKey = api.post("/products/import?dry_run=false", body(csv, hq), ADMIN);
        assertThat(noKey.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(noKey.getBody().get("code").asString()).isEqualTo("idempotency_key_missing");
        assertThat(products()).isZero();

        String key = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> first = apply(body(csv, hq), ADMIN, key);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> again = apply(body(csv, hq), ADMIN, key);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(products()).isEqualTo(1);
        assertThat(openings()).isEqualTo(1);
        assertThat(stockAt(hq, productNamed("Test Replay Salt"))).isEqualByComparingTo("12");
    }

    @Test
    void anotherPersonsKeyIsRefusedAndNothingIsAdded() {
        RetailTestSupport someoneElse = new RetailTestSupport(http, t);
        String key = UUID.randomUUID().toString();
        Map<String, Object> list = body(HEADER + "\nTest Key Torch,Test Lights,Piece,5,2000,3000\n", hq);
        ResponseEntity<JsonNode> made = apply(list, ADMIN, key);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.OK);

        KeyOwnership.refused(
                someoneElse.postKeyed("/products/import?dry_run=false", list, ADMIN, "*", key), made, list);
        assertThat(products()).isEqualTo(1);
        assertThat(openings()).isEqualTo(1);
        assertThat(KeyOwnership.holders(t.tenantId(), key)).containsExactly(api.userId());
    }

    @Test
    void aNameAlreadyInTheListIsSkippedWithItsCodeOrTakesTheQuantityWithStockOnly() {
        apply(HEADER + "\nTest Rice 1kg,Test Food,Piece,5,4000,5000\n", hq);
        UUID rice = productNamed("Test Rice 1kg");

        ResponseEntity<JsonNode> skipped = check(HEADER + "\ntest rice 1KG,Test Food,Piece,8,4000,5000\n", hq);
        JsonNode row = skipped.getBody().get("rows").get(0);
        assertThat(row.get("outcome").asString()).isEqualTo("skipped");
        assertThat(row.get("existing_code").asString()).isNotBlank();
        assertThat(row.get("message").asString()).contains("Add to its stock");

        String stockOnly =
                "description,category,unit,qty,sell_price,stock_only\nTest Rice 1kg,Test Food,Piece,8,,yes\n";
        ResponseEntity<JsonNode> r = apply(stockOnly, hq);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("stock_added").asInt()).isEqualTo(1);
        assertThat(r.getBody().get("rows").get(0).get("outcome").asString()).isEqualTo("stock");
        // Exactly the quantity typed is added, 5 becomes 13; no second item.
        assertThat(stockAt(hq, rice)).isEqualByComparingTo("13");
        assertThat(products()).isEqualTo(1);
    }

    // JUSTIFICATION-A3: the review of #871 asks a test of the name race and of the import's trace, one each.
    @Test
    void aNameAddedBetweenTheCheckAndTheApplyComesBackWithItsQuantityAndCode() {
        // The Lead on the review of #871: the check passes Test Soap with 24; another phone then adds Test Soap.
        // The apply adds the other rows and answers the Soap row skipped, naming the item and the 24, so the screen
        // (or the outbox, with Fix) shows it with Add to its stock; its stock is never dropped unseen.
        String list =
                HEADER + "\nTest Soap,Test Cleaning,Piece,24,2000,2500\nTest Brush,Test Cleaning,Piece,3,500,800\n";
        assertThat(check(list, hq).getBody().get("added").asInt()).isEqualTo(2);
        apply(HEADER + "\nTest Soap,Test Cleaning,Piece,5,2000,2500\n", hq);
        UUID soap = productNamed("Test Soap");

        ResponseEntity<JsonNode> r = apply(list, hq);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode skipped = r.getBody().get("rows").get(0);
        assertThat(skipped.get("outcome").asString()).isEqualTo("skipped");
        assertThat(skipped.get("qty").asString()).isEqualTo("24");
        assertThat(skipped.get("existing_code").asString()).isNotBlank();
        assertThat(r.getBody().get("rows").get(1).get("outcome").asString()).isEqualTo("added");
        assertThat(stockAt(hq, soap)).isEqualByComparingTo("5");
        assertThat(stockAt(hq, productNamed("Test Brush"))).isEqualByComparingTo("3");

        // Add to its stock: one row of stock_only posts the 24 to the item already in the list.
        String addTo = "description,category,unit,qty,sell_price,stock_only\nTest Soap,Test Cleaning,Piece,24,,yes\n";
        assertThat(apply(addTo, hq).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stockAt(hq, soap)).isEqualByComparingTo("29");
    }

    @Test
    void anImportsStockIsTracedToItByItsMovementsAndEntries() {
        // Review of #871: every opening movement and journal entry of one apply carries the same source id.
        apply(HEADER + "\nTest Trace Cup,Test Home,Piece,4,100,200\nTest Trace Plate,Test Home,Piece,6,150,300\n", hq);
        assertThat(scalar(
                        "SELECT count(DISTINCT source_id) FROM retail_stock_movements WHERE tenant_id = ?"
                                + " AND note = 'Import items'",
                        t.tenantId()))
                .isEqualTo(1);
        assertThat(scalar(
                        "SELECT count(DISTINCT source_id) FROM journal_entries WHERE tenant_id = ?"
                                + " AND source_type = 'retail.quick_add'",
                        t.tenantId()))
                .isEqualTo(1);
    }

    @Test
    void aCommaUsedAsADecimalPointIsRefusedAndThousandsCommasAreRead() {
        ResponseEntity<JsonNode> r = check(
                HEADER + "\nTest Rope,Test Hardware,Piece,\"2,5\",100,300\nTest Wire,Test Hardware,Piece,1,100,\"1,5\""
                        + "\nTest Pipe,Test Hardware,Piece,\"1,200\",\"9,000\",\"12,500\"\n",
                hq);
        JsonNode rows = r.getBody().get("rows");
        assertThat(rows.get(0).get("outcome").asString()).isEqualTo("error");
        assertThat(rows.get(0).get("message").asString()).contains("Use a point for decimals");
        assertThat(rows.get(1).get("outcome").asString()).isEqualTo("error");
        assertThat(rows.get(1).get("message").asString()).contains("Use a point for decimals");
        assertThat(rows.get(2).get("outcome").asString()).isEqualTo("added");
        assertThat(rows.get(2).get("qty").asString()).isEqualTo("1200");
        // A file with a wrong row adds nothing, its good rows included.
        String mixed =
                HEADER + "\nTest Rope,Test Hardware,Piece,\"2,5\",100,300\nTest Nail,Test Hardware,Piece,4,10,20\n";
        assertThat(apply(mixed, hq).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(products()).isZero();
    }

    @Test
    void sellingBelowBuyingIsAWarningAndTheBuyingPriceIsNeeded() {
        ResponseEntity<JsonNode> r = apply(
                HEADER + "\nTest Torch,Test Lights,Piece,1,5000,4000\nTest Lamp,Test Lights,Piece,2,2500,3000\n", hq);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("rows").get(0).get("message").asString())
                .contains("The selling price is below the buying price.");
        assertThat(products()).isEqualTo(2);
        // Issue #1161 (ADR-174): a list with quantities adds every new item with its buying price.
        ResponseEntity<JsonNode> missing = check(HEADER + "\nTest Shade,Test Lights,Piece,2,,3000\n", hq);
        assertThat(missing.getBody().get("rows").get(0).get("outcome").asString())
                .isEqualTo("error");
        assertThat(missing.getBody().get("rows").get(0).get("message").asString())
                .contains("buying price");
    }

    @Test
    void aListBoughtWithCashIsOnePurchaseAtTheShopPaidFromItsCash() {
        UUID held = productNamed(apply(HEADER + "\nTest Held Jug,Test Home,Piece,1,700,900\n", hq)
                .getBody()
                .get("rows")
                .get(0)
                .get("description")
                .asString());
        Map<String, Object> list = body(
                HEADER
                        + ",stock_only\nTest Paid Jar,Test Home,Piece,4,1000,1500,\nTest Held Jug,Test Home,Piece,2,800,,yes\n",
                br2);
        list.put("paid_from", "cash");
        ResponseEntity<JsonNode> r = apply(list, ADMIN, UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("paid_minor").asLong()).isEqualTo(5_600);
        String purchaseNo = r.getBody().get("purchase_no").asString();
        assertThat(scalar(
                        "SELECT count(*) FROM retail_purchases WHERE tenant_id = ? AND purchase_no = ?"
                                + " AND payment_method = 'cash' AND total_minor = 5600",
                        t.tenantId(),
                        purchaseNo))
                .isEqualTo(1);
        assertThat(stockAt(br2, productNamed("Test Paid Jar"))).isEqualByComparingTo("4");
        assertThat(stockAt(br2, held)).isEqualByComparingTo("2");
        // Bought, never opening stock: only the first list's row went in against opening balance equity.
        assertThat(openings()).isEqualTo(1);
    }

    @Test
    void aListBoughtNeedsEveryRowsPriceTheSupplierOnCreditAndTheInternet() {
        Map<String, Object> noPrice = body(HEADER + "\nTest Paid Pot,Test Home,Piece,4,,1500\n", hq);
        noPrice.put("paid_from", "mobile_money");
        assertThat(apply(noPrice, ADMIN, UUID.randomUUID().toString())
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
        Map<String, Object> credit = body(HEADER + "\nTest Paid Pot,Test Home,Piece,4,1000,1500\n", hq);
        credit.put("paid_from", "credit");
        ResponseEntity<JsonNode> noSupplier =
                apply(credit, ADMIN, UUID.randomUUID().toString());
        assertThat(noSupplier.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(noSupplier.getBody().toString()).contains("supplier_id");
        UUID supplier = RetailTestSupport.id(api.post("/suppliers", Map.of("name", "Test Supplier 01"), ADMIN));
        credit.put("supplier_id", supplier);
        assertThat(apply(credit, ADMIN, UUID.randomUUID().toString()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(scalar(
                        "SELECT count(*) FROM retail_purchases WHERE tenant_id = ? AND payment_method = 'credit'"
                                + " AND supplier_id = ?",
                        t.tenantId(),
                        supplier))
                .isEqualTo(1);
    }

    // JUSTIFICATION-A3: the review of #1163 (must-fix 2 and 3) asks a test of each; one per refusal that no longer
    // happens.
    @Test
    void aListWithNoQuantitiesBoughtNothingSoPaidWithIsNotAskedAndItsItemsAreAdded() {
        // An owner pastes items with prices and no How many, and leaves Paid with on Cash: nothing was bought.
        Map<String, Object> list = body(
                HEADER
                        + "\nTest Price Only Cup,Test Home,Piece,,400,700\nTest Price Only Bowl,Test Home,Piece,,600,900\n",
                hq);
        list.put("paid_from", "cash");
        ResponseEntity<JsonNode> r = apply(list, ADMIN, UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("added").asInt()).isEqualTo(2);
        assertThat(r.getBody().has("purchase_no")).isFalse();
        assertThat(products()).isEqualTo(2);
        assertThat(scalar("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        // Review of #1163 (finding 9): every How many at 0 bought nothing too, so someone who may not buy stock is not
        // refused for it.
        String mayNotBuy = "retail.catalogue.manage,retail.stock.read,retail.stocktake.commit,retail.stocktake.count,"
                + "retail.profit.read";
        Map<String, Object> zeros = body(HEADER + "\nTest Zero Jug,Test Home,Piece,0,500,800\n", hq);
        zeros.put("paid_from", "cash");
        ResponseEntity<JsonNode> none =
                apply(zeros, mayNotBuy, UUID.randomUUID().toString());
        assertThat(none.getStatusCode()).as("%s", none.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(products()).isEqualTo(3);
        assertThat(scalar("SELECT count(*) FROM retail_purchases WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    @Test
    void aListKeptOnThePhoneBeforeTheRuleIsTakenWithoutBuyingPrices() {
        // ADR-153: a list kept offline by a build from before every add needed its buying price (its block has no
        // rules)
        // is never stuck in the outbox. Review of #1163 (findings 3 and 5): the marker is the block, never a date, so
        // the
        // times are an hour ago on the clock the server reads and the test never expires.
        Instant made = Instant.now().minus(Duration.ofHours(1));
        // A list kept by this build (rules 2) needs the buying price like one sent online.
        Map<String, Object> newBuild = body(HEADER + "\nTest Kept Fork,Test Home,Piece,3,,800\n", hq);
        newBuild.put(
                "offline",
                Map.of(
                        "occurred_at",
                        made.toString(),
                        "online_as_of",
                        made.minus(Duration.ofHours(1)).toString(),
                        "rules",
                        RetailCatalogue.COST_RULES));
        ResponseEntity<JsonNode> kept = api.post("/products/import?dry_run=true", newBuild, ADMIN);
        assertThat(kept.getBody().get("rows").get(0).get("outcome").asString())
                .as("%s", kept.getBody())
                .isEqualTo("error");
        Map<String, Object> list = body(HEADER + "\nTest Kept Ladle,Test Home,Piece,3,,800\n", hq);
        list.put(
                "offline",
                Map.of(
                        "occurred_at",
                        made.toString(),
                        "online_as_of",
                        made.minus(Duration.ofHours(1)).toString()));
        ResponseEntity<JsonNode> r = apply(list, ADMIN, UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(stockAt(hq, productNamed("Test Kept Ladle"))).isEqualByComparingTo("3");
        // The same list sent online now needs the buying price.
        ResponseEntity<JsonNode> online = check(HEADER + "\nTest Kept Spoon,Test Home,Piece,3,,800\n", hq);
        assertThat(online.getBody().get("rows").get(0).get("outcome").asString())
                .isEqualTo("error");
    }

    @Test
    void someoneWhoMayNotReadCostAddsNoItemsFromAList() {
        String noProfit = "retail.catalogue.manage,retail.stock.read,retail.stocktake.commit,retail.stocktake.count";
        Map<String, Object> list =
                body("description,category,unit,qty,sell_price\nTest Quiet Fan,Test Home,Piece,2,900\n", hq);
        ResponseEntity<JsonNode> r = apply(list, noProfit, UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(r.getBody().get("code").asString()).isEqualTo("add_item_needs_buying_prices");
        assertThat(products()).isZero();
    }

    @Test
    void theStockNeedsTheCountPermissionAtTheShopAndNothingIsMadeWithoutIt() {
        String csv = HEADER + "\nTest No Count Lamp,Test Lights,Piece,3,1000,2000\n";
        String noCount = "retail.catalogue.manage,retail.stock.read,retail.profit.read";
        assertThat(api.post("/products/import?dry_run=true", body(csv, hq), noCount)
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
        assertThat(apply(body(csv, hq), noCount, UUID.randomUUID().toString())
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
        assertThat(products()).isZero();
    }

    @Test
    void aListKeptOnThePhoneIsDatedTheDayItWasMadeAndSentOnce() {
        LocalDate yesterday = LocalDate.now(ZONE).minusDays(1);
        Instant made = yesterday.atTime(12, 0).atZone(ZONE).toInstant();
        Map<String, Object> list = body(HEADER + "\nTest Offline Bucket,Test Home,Piece,6,3000,4500\n", hq);
        String asOf = made.minus(Duration.ofHours(1)).toString();
        list.put("offline", Map.of("occurred_at", made.toString(), "online_as_of", asOf));
        String key = UUID.randomUUID().toString();

        ResponseEntity<JsonNode> first = apply(list, ADMIN, key);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(apply(list, ADMIN, key).getHeaders().getFirst("Idempotent-Replayed"))
                .isEqualTo("true");
        assertThat(products()).isEqualTo(1);
        assertThat(openings()).isEqualTo(1);
        List<String> audits = TestDatabase.owner()
                .sql(
                        "SELECT data::text FROM audit_log WHERE tenant_id = ? AND action = 'retail.entry.recorded_offline'")
                .params(t.tenantId())
                .query(String.class)
                .list();
        assertThat(audits).hasSize(1);
        assertThat(audits.getFirst()).contains("retail.product_import").contains(yesterday.toString());
        assertThat(scalar(
                        "SELECT count(*) FROM journal_entries WHERE tenant_id = ? AND source_type = 'retail.quick_add'"
                                + " AND entry_date = ?",
                        t.tenantId(),
                        yesterday))
                .isEqualTo(1);
    }

    /**
     * Issue #1704: two items already in the list take stock while a sale of both holds the first and goes on to the second. The
     * import waits for the first and holds neither, whatever the order of the file.
     */
    @Test
    void anImportHoldsNoStockThatASaleOfTheSameItemsGoesOnTo() throws Exception {
        List<UUID> two = twoInStock("TURN");
        addedWhileASaleHolds(two.getFirst(), two.reversed(), STOCK_LOCK, two.getLast());
        assertThat(two).allSatisfy(item -> assertThat(stockAt(hq, item)).isEqualByComparingTo("13"));
    }

    /** Issue #1704: nor does it hold the numbering of the journal, which the sale takes after its stock, while it waits for stock. */
    @Test
    void anImportThatWaitsForStockLeavesTheJournalFree() throws Exception {
        List<UUID> two = twoInStock("BOOKS");
        addedWhileASaleHolds(
                two.getLast(),
                two,
                "SELECT 1 FROM tenant_sequences WHERE tenant_id = ? AND sequence_key = 'journal_no' FOR UPDATE",
                t.tenantId());
        assertThat(two).allSatisfy(item -> assertThat(stockAt(hq, item)).isEqualByComparingTo("13"));
    }

    /**
     * Issue #1710: one entry for the whole list, posted at its end: of the same shop and day, naming the import and how many items
     * it holds, so the items are found by its movements.
     */
    @Test
    void anImportIsOneEntryThatNamesItAndItsItems() {
        assertThat(apply(PARTS, br2).getStatusCode()).isEqualTo(HttpStatus.OK);
        UUID importId = TestDatabase.owner()
                .sql(
                        "SELECT DISTINCT source_id FROM retail_stock_movements WHERE tenant_id = ? AND note = 'Import items'")
                .param(t.tenantId())
                .query(UUID.class)
                .single();
        assertThat(TestDatabase.owner()
                        .sql(
                                "SELECT reference || ' | ' || memo FROM journal_entries WHERE tenant_id = ? AND source_id = ?")
                        .params(t.tenantId(), importId)
                        .query(String.class)
                        .list())
                .containsExactly("Import items " + importId.toString().substring(0, 8)
                        + " | Opening stock from Import items, 3 items");
    }

    /**
     * Issue #1710: the books of a list by account, shop and day, the same with one entry for the list as with one for each item,
     * to the shilling: the amount of each item is rounded by itself, 0.5 at 333 is 167 (twice) and 1.25 at 1,001 is 1,251. The
     * rounded sum would be 1,584.
     */
    @Test
    void theBooksOfAnImportAreTheSumOfItsItemsEachRounded() {
        assertThat(apply(PARTS, br2).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(booksOf("retail.quick_add"))
                .containsExactly(
                        "inventory " + br2 + " " + LocalDate.now(ZONE) + " 1585",
                        "opening_balance_equity " + br2 + " " + LocalDate.now(ZONE) + " -1585");
        assertThat(openings()).isEqualTo(3);
    }

    /**
     * Issue #1710: Import items has no undo, so a wrong quantity is put right by a count of that item. The count posts its own entry
     * for that item alone, and the import's one entry stays as it is.
     */
    @Test
    void aWrongQuantityOfAnImportIsPutRightByACountOfThatItem() {
        assertThat(apply(PARTS, br2).getStatusCode()).isEqualTo(HttpStatus.OK);
        api.stockUp(br2, productNamed("Test Part A"), "0");
        assertThat(booksOf("retail.quick_add")).contains("inventory " + br2 + " " + LocalDate.now(ZONE) + " 1585");
        assertThat(scalar(
                        "SELECT sum(l.debit - l.credit) FROM journal_lines l JOIN gl_accounts a ON a.id = l.account_id"
                                + " WHERE l.tenant_id = ? AND a.system_key = 'inventory'",
                        t.tenantId()))
                .isEqualTo(1_585 - 167);
        assertThat(stockAt(br2, productNamed("Test Part B"))).isEqualByComparingTo("0.5");
    }

    /** Issue #1710: the entry is posted last; when it is refused, as in a closed month, nothing of the list is left. */
    @Test
    void anImportWhoseEntryIsRefusedLeavesNothing() {
        LocalDate today = LocalDate.now(ZONE);
        TestDatabase.owner()
                .sql("INSERT INTO gl_periods (id, tenant_id, year, month, status) VALUES (?, ?, ?, ?, 'closed')")
                .params(UUID.randomUUID(), t.tenantId(), today.getYear(), today.getMonthValue())
                .update();
        ResponseEntity<JsonNode> refused = apply(PARTS, hq);
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("period_closed");
        assertThat(products()).isZero();
        for (String table : List.of("retail_stock_movements", "retail_stock_balances", "journal_entries")) {
            assertThat(scalar("SELECT count(*) FROM " + table + " WHERE tenant_id = ?", t.tenantId()))
                    .as(table)
                    .isZero();
        }
    }

    /** Issue #1710: a list bought is one entry too, of its purchase, and a void of that purchase takes it out of the books and the stock. */
    @Test
    void aListBoughtIsOneEntryAndItsPurchaseCanBeVoided() {
        Map<String, Object> list = body(PARTS, br2);
        list.put("paid_from", "cash");
        assertThat(apply(list, ADMIN, UUID.randomUUID().toString()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(booksOf("retail.quick_add")).isEmpty();
        assertThat(entriesOf("retail.purchase")).isEqualTo(1);
        assertThat(booksOf("retail.purchase")).contains("inventory " + br2 + " " + LocalDate.now(ZONE) + " 1585");

        UUID purchase = TestDatabase.owner()
                .sql("SELECT id FROM retail_purchases WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(UUID.class)
                .single();
        ResponseEntity<JsonNode> voided = api.postKeyed(
                "/purchases/" + purchase + "/void",
                Map.of("reason", "Test typed twice"),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(voided.getStatusCode().is2xxSuccessful())
                .as("%s", voided.getBody())
                .isTrue();
        assertThat(booksOf("retail.purchase"))
                .allSatisfy(line -> assertThat(line).endsWith(" 0"));
        assertThat(stockAt(br2, productNamed("Test Part A"))).isEqualByComparingTo("0");
    }

    /**
     * Issue #1710: an import in the middle of its list, one item added and the next still to come, holds nothing that a sale or an
     * order of other items needs. Both are saved while the import goes on. It held the numbering of the journal from its first item.
     */
    @Test
    void aSaleAndAnOrderOfOtherItemsAreSavedWhileAnImportIsGoingOn() throws Exception {
        List<UUID> two = twoInStock("LONG");
        UUID sold = api.product("LONG-SOLD", 1_000, 1_500);
        api.stockUp(hq, sold, "10");
        try (Connection holder = TestDatabase.ownerDataSource().getConnection()) {
            holder.setAutoCommit(false);
            // The second item itself, not its stock: the import passes its locks and stops at that item's movement.
            HeldLocks.run(holder, "SELECT 1 FROM retail_products WHERE id = ? FOR UPDATE", two.getLast());
            CompletableFuture<ResponseEntity<JsonNode>> going =
                    HeldLocks.sentAndWaitingFor(holder, () -> apply(threeMoreOf(two), hq));

            ResponseEntity<JsonNode> sale = api.sell(hq, "cash", sold, "1");
            assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.CREATED);
            ResponseEntity<JsonNode> order = api.postKeyed(
                    "/orders",
                    Map.of(
                            "branch_id",
                            hq,
                            "source",
                            "phone",
                            "customer_name",
                            "Test Customer 01",
                            "customer_phone",
                            "+256700000011",
                            "delivery_place",
                            "Test Place, Plot 1",
                            "delivery_date",
                            LocalDate.now(ZONE).toString(),
                            "delivery_fee_minor",
                            0,
                            "lines",
                            List.of(Map.of("product_id", sold, "qty", "2"))),
                    ADMIN + ",retail.order.manage",
                    "*",
                    UUID.randomUUID().toString());
            assertThat(order.getStatusCode()).as("%s", order.getBody()).isEqualTo(HttpStatus.CREATED);
            assertThat(going).as("the import is still going on").isNotDone();

            holder.commit();
            ResponseEntity<JsonNode> done = going.get(20, TimeUnit.SECONDS);
            assertThat(done.getStatusCode()).as("%s", done.getBody()).isEqualTo(HttpStatus.OK);
        }
        assertThat(two).allSatisfy(item -> assertThat(stockAt(hq, item)).isEqualByComparingTo("13"));
        assertThat(stockAt(hq, sold)).isEqualByComparingTo("9");
    }

    static final String PARTS = HEADER
            + "\nTest Part A,Test Parts,Kilo,0.5,333,400\nTest Part B,Test Parts,Kilo,0.5,333,400"
            + "\nTest Part C,Test Parts,Kilo,1.25,1001,1200\n";

    /** What the entries of this source put on each account, shop and day: debit less credit. */
    List<String> booksOf(String sourceType) {
        return TestDatabase.owner()
                .sql("""
                        SELECT a.system_key || ' ' || e.branch_id || ' ' || e.entry_date || ' ' || sum(l.debit - l.credit)
                          FROM journal_entries e
                          JOIN journal_lines l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
                          JOIN gl_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
                         WHERE e.tenant_id = ? AND e.source_type = ?
                         GROUP BY a.system_key, e.branch_id, e.entry_date
                         ORDER BY 1
                        """)
                .params(t.tenantId(), sourceType)
                .query(String.class)
                .list();
    }

    long entriesOf(String sourceType) {
        return scalar(
                "SELECT count(*) FROM journal_entries WHERE tenant_id = ? AND source_type = ?",
                t.tenantId(),
                sourceType);
    }

    static final String STOCK_LOCK = "SELECT 1 FROM retail_stock_balances WHERE product_id = ? FOR UPDATE";

    /** Two items with 10 at the head office, in the order of their ids. */
    List<UUID> twoInStock(String code) {
        List<UUID> two = Stream.of(api.product(code + "-1", 1_000, 1_500), api.product(code + "-2", 1_000, 1_500))
                .sorted()
                .toList();
        two.forEach(item -> api.stockUp(hq, item, "10"));
        return two;
    }

    /** Imports 3 more of each item, in this order, while a sale holds the stock of {@code held} and then takes {@code next}. */
    void addedWhileASaleHolds(UUID held, List<UUID> items, String next, UUID ofNext) throws Exception {
        List<String> codes = items.stream().map(this::codeOf).toList();
        String csv = threeMoreOf(items);
        try (Connection sale = TestDatabase.ownerDataSource().getConnection()) {
            sale.setAutoCommit(false);
            HeldLocks.run(sale, STOCK_LOCK, held);
            CompletableFuture<ResponseEntity<JsonNode>> sent = HeldLocks.sentAndWaitingFor(sale, () -> apply(csv, hq));
            HeldLocks.run(sale, next, ofNext);
            sale.commit();
            ResponseEntity<JsonNode> done = sent.get(20, TimeUnit.SECONDS);
            assertThat(done.getStatusCode()).as("%s", done.getBody()).isEqualTo(HttpStatus.OK);
            // The answer keeps the lines of the file, in its order.
            JsonNode rows = done.getBody().get("rows");
            for (int i = 0; i < codes.size(); i++) {
                assertThat(rows.get(i).get("line").asInt()).isEqualTo(i + 2);
                assertThat(rows.get(i).get("message").asString()).contains(codes.get(i));
            }
        }
    }

    String threeMoreOf(List<UUID> items) {
        return "description,category,unit,qty,sell_price,stock_only\n"
                + items.stream()
                        .map(this::codeOf)
                        .map(c -> "Test Product %s,Test Category %s,u-%s,3,,yes\n".formatted(c, c, c.toLowerCase()))
                        .collect(Collectors.joining());
    }

    String codeOf(UUID product) {
        return TestDatabase.owner()
                .sql("SELECT code FROM retail_products WHERE id = ?")
                .param(product)
                .query(String.class)
                .single();
    }
}
