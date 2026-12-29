package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.HeldLocks;
import java.sql.Connection;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Edit a sale (issue #1010, ADR-044 amendment, FR-RET-04): a sale is replaced in one transaction by a corrected one that keeps its
 * date, the original is kept voided and names its replacement, the money effect is dated the day of the edit so a day already
 * counted is not rewritten, and what the void refuses an edit refuses. All names and amounts are fabricated.
 */
class RetailSaleEditIT extends IntegrationTest {

    /** The permission to delete and to sell, without the rest of an administrator. */
    static final String VOID_ONLY = "retail.sale.void,retail.sale.read,retail.stock.read";

    static final String CASH_BOOK = "retail.cashbook.read,retail.till.close";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID product;
    LocalDate today;
    LocalDate yesterday;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-sale-edit", false, true);
        // ADR-148 as amended: reasons are off by default; these tests prove the refusals while the Owner asks for them.
        RetailTestSupport.askForReasons(t);
        api = new RetailTestSupport(http, t);
        product = api.product("CBL-1.5", 1_500, 2_000);
        today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        yesterday = today.minusDays(1);
        api.stockUp(t.headOffice(), product, "10");
    }

    /** A sale of the cable on {@code date} at {@code price} each. */
    ResponseEntity<JsonNode> sellOn(LocalDate date, String method, String qty, long price) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("sale_date", date.toString());
        body.put("payment_method", method);
        if (method.equals("credit")) {
            body.put("buyer_name", "Test Buyer 01");
        }
        body.put("lines", List.of(Map.of("product_id", product, "qty", qty, "unit_price_minor", price)));
        ResponseEntity<JsonNode> r =
                api.postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r;
    }

    ResponseEntity<JsonNode> edit(UUID sale, Object body, String permissions, String key) {
        return api.postKeyed("/sales/" + sale + "/edit", body, permissions, "*", key);
    }

    ResponseEntity<JsonNode> edit(UUID sale, Object body) {
        return edit(sale, body, ADMIN, UUID.randomUUID().toString());
    }

    static Map<String, Object> price(int lineNo, long unitPrice, String reason) {
        return Map.of("reason", reason, "lines", List.of(Map.of("line_no", lineNo, "unit_price_minor", unitPrice)));
    }

    static String code(ResponseEntity<JsonNode> r) {
        return r.getBody().get("code").asString();
    }

    String stock() {
        return api.get("/stock?branch_id=" + t.headOffice(), ADMIN)
                .getBody()
                .get("items")
                .get(0)
                .get("qty")
                .asString();
    }

    JsonNode saleOf(UUID id) {
        return api.get("/sales/" + id, ADMIN).getBody();
    }

    long count(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    /**
     * The gg2 case: a sale made yesterday at the wrong price is corrected today. The replacement keeps yesterday's date, so that
     * day's sales show the right price, the original stays voided and names it, and stock is unchanged by a price only change.
     */
    @Test
    void aPriceCorrectionKeepsTheDateAndTheStock() {
        JsonNode original = sellOn(yesterday, "cash", "1", 2_000).getBody();
        UUID oldId = UUID.fromString(original.get("id").asString());
        assertThat(stock()).isEqualTo("9.000");

        ResponseEntity<JsonNode> edited = edit(oldId, price(1, 2_500, "Wrong price typed"));
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode made = edited.getBody();
        UUID newId = UUID.fromString(made.get("id").asString());
        assertThat(newId).isNotEqualTo(oldId);
        assertThat(made.get("sale_date").asString()).isEqualTo(yesterday.toString());
        assertThat(made.get("status").asString()).isEqualTo("completed");
        assertThat(made.get("total_minor").asLong()).isEqualTo(2_500);
        assertThat(made.get("paid_minor").asLong()).isEqualTo(2_500);
        assertThat(made.get("lines").get(0).get("unit_price_minor").asLong()).isEqualTo(2_500);
        assertThat(made.get("lines").get(0).get("unit_cost_minor").asLong()).isEqualTo(1_500);
        assertThat(made.get("edit").get("replaces_sale_id").asString()).isEqualTo(oldId.toString());
        assertThat(made.get("edit").get("replaces_sale_no").asString())
                .isEqualTo(original.get("sale_no").asString());
        assertThat(made.get("edit").get("money_day").asString()).isEqualTo(today.toString());

        JsonNode old = saleOf(oldId);
        assertThat(old.get("status").asString()).isEqualTo("voided");
        assertThat(old.get("void_reason").asString()).isEqualTo("Edited: Wrong price typed");
        assertThat(old.get("edit").get("replaced_by_sale_id").asString()).isEqualTo(newId.toString());
        assertThat(old.get("edit").get("replaced_by_sale_no").asString())
                .isEqualTo(made.get("sale_no").asString());
        assertThat(old.get("total_minor").asLong())
                .as("the original is kept as it was")
                .isEqualTo(2_000);

        // A price only change leaves the stock where it was.
        assertThat(stock()).isEqualTo("9.000");
        // The sales of yesterday show the corrected price, once.
        assertThat(count(
                        "SELECT coalesce(sum(total_minor), 0) FROM retail_sales WHERE tenant_id = ? AND sale_date = ? AND status = 'completed'",
                        t.tenantId(),
                        java.sql.Date.valueOf(yesterday)))
                .isEqualTo(2_500);
        assertThat(count("SELECT count(*) FROM audit_log WHERE entity_id = ? AND action = 'retail.sale.edited'", newId))
                .isEqualTo(1);
        assertThat(count("SELECT count(*) FROM audit_log WHERE entity_id = ? AND action = 'retail.sale.voided'", oldId))
                .isEqualTo(1);
        // The audit entry says who changed what: the old and the new price of the line, and why.
        String sql = "SELECT %s FROM audit_log WHERE entity_id = ? AND action = 'retail.sale.edited'";
        assertThat(count(sql.formatted("(data -> 'before' -> 'lines' -> 0 ->> 'unit_price_minor')::bigint"), newId))
                .isEqualTo(2_000);
        assertThat(count(sql.formatted("(data -> 'after' -> 'lines' -> 0 ->> 'unit_price_minor')::bigint"), newId))
                .isEqualTo(2_500);
        assertThat(TestDatabase.owner()
                        .sql(sql.formatted("data -> 'after' ->> 'reason'"))
                        .param(newId)
                        .query(String.class)
                        .single())
                .isEqualTo("Wrong price typed");
        assertThat(TestDatabase.owner()
                        .sql(sql.formatted("data -> 'after' ->> 'replaces_sale_id'"))
                        .param(newId)
                        .query(String.class)
                        .single())
                .isEqualTo(oldId.toString());
    }

    /**
     * ADR-022 and ADR-044: a day already counted is never rewritten. The original's entries stay on yesterday, the void and the
     * corrected sale's entries are dated today, and the cash book shows yesterday as it was and the difference today.
     */
    @Test
    void theMoneyEffectIsDatedTodayAndYesterdayIsNotRewritten() {
        UUID oldId = RetailTestSupport.id(sellOn(yesterday, "cash", "1", 2_000));
        UUID newId = RetailTestSupport.id(edit(oldId, price(1, 2_500, "Wrong price typed")));

        List<String> dates = TestDatabase.owner()
                .sql("SELECT e.entry_date || ' ' || (e.reverses_entry_id IS NOT NULL) FROM journal_entries e"
                        + " WHERE e.tenant_id = ? AND e.source_id = ? ORDER BY e.entry_no")
                .params(t.tenantId(), oldId)
                .query(String.class)
                .list();
        assertThat(dates).containsExactly(yesterday + " false", yesterday + " false", today + " true", today + " true");
        assertThat(count(
                        "SELECT count(*) FROM journal_entries WHERE tenant_id = ? AND source_id = ? AND entry_date = ?",
                        t.tenantId(),
                        newId,
                        java.sql.Date.valueOf(today)))
                .isEqualTo(2);
        RetailSalesIT.assertEntriesBalance(oldId);
        RetailSalesIT.assertEntriesBalance(newId);
        assertThat(RetailSalesIT.netBySystemKey(oldId))
                .allSatisfy((key, net) -> assertThat(net).as(key).isZero());
        assertThat(RetailSalesIT.netBySystemKey(newId).get("sales_revenue")).isEqualTo(-2_500L);
        assertThat(RetailSalesIT.netBySystemKey(newId).get("cash_on_hand")).isEqualTo(2_500L);

        JsonNode days = api.get(
                        "/reports/cash/daily?branch_id=" + t.headOffice() + "&from=" + yesterday + "&to=" + today,
                        CASH_BOOK)
                .getBody()
                .get("items");
        JsonNode before = null;
        JsonNode now = null;
        for (JsonNode d : days) {
            if (d.get("business_date").asString().equals(yesterday.toString())) {
                before = d;
            } else if (d.get("business_date").asString().equals(today.toString())) {
                now = d;
            }
        }
        assertThat(before).isNotNull();
        assertThat(before.get("cash_takings_minor").asLong())
                .as("yesterday as it was")
                .isEqualTo(2_000);
        assertThat(before.get("cash_sale_voids_minor").asLong()).isZero();
        assertThat(now).isNotNull();
        assertThat(now.get("cash_takings_minor").asLong())
                .as("the corrected sale's money, today")
                .isEqualTo(2_500);
        assertThat(now.get("cash_sale_voids_minor").asLong())
                .as("the original's, taken out today")
                .isEqualTo(2_000);
    }

    /** A quantity change moves the stock by the difference and refuses what the stock cannot give, leaving the sale as it was. */
    @Test
    void aQuantityCorrectionMovesTheStockAndAShortStockLeavesTheSaleAlone() {
        UUID oldId = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        Map<String, Object> three =
                Map.of("reason", "Sold three, not one", "lines", List.of(Map.of("line_no", 1, "qty", "3")));
        ResponseEntity<JsonNode> edited = edit(oldId, three);
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(edited.getBody().get("total_minor").asLong()).isEqualTo(6_000);
        assertThat(edited.getBody().get("lines").get(0).get("qty").asString()).isEqualTo("3.000");
        assertThat(stock()).isEqualTo("7.000");

        UUID second = RetailTestSupport.id(edited);
        Map<String, Object> tooMany =
                Map.of("reason", "Sold a hundred", "lines", List.of(Map.of("line_no", 1, "qty", "100")));
        ResponseEntity<JsonNode> refused = edit(second, tooMany);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(refused)).isEqualTo("insufficient_stock");
        assertThat(saleOf(second).get("status").asString())
                .as("the void was rolled back")
                .isEqualTo("completed");
        assertThat(stock()).isEqualTo("7.000");
        assertThat(count(
                        "SELECT count(*) FROM retail_sales WHERE tenant_id = ? AND replaces_sale_id = ?",
                        t.tenantId(),
                        second))
                .isZero();
    }

    /** A price not above cost is refused as a sale's is, and nothing changes. */
    @Test
    void aPriceNotAboveCostIsRefusedAndTheSaleIsKept() {
        UUID oldId = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        ResponseEntity<JsonNode> refused = edit(oldId, price(1, 1_000, "Meant to sell cheap"));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(refused)).isEqualTo("price_below_cost");
        assertThat(saleOf(oldId).get("status").asString()).isEqualTo("completed");
        assertThat(stock()).isEqualTo("9.000");
    }

    /** The way of paying can change between cash, mobile money and bank; the money moves to the other account today. */
    @Test
    void theWayOfPayingCanBeCorrected() {
        UUID oldId = RetailTestSupport.id(sellOn(yesterday, "cash", "1", 2_000));
        Map<String, Object> body = Map.of(
                "reason", "Paid by mobile money",
                "payment_method", "mobile_money",
                "lines", List.of(Map.of("line_no", 1)));
        ResponseEntity<JsonNode> edited = edit(oldId, body);
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(edited.getBody().get("payment_method").asString()).isEqualTo("mobile_money");
        UUID newId = RetailTestSupport.id(edited);
        assertThat(RetailSalesIT.netBySystemKey(newId).get("mobile_money")).isEqualTo(2_000L);
        assertThat(RetailSalesIT.netBySystemKey(oldId).get("cash_on_hand")).isZero();
    }

    /** A credit sale nothing was paid on is edited and stays a credit sale; its method cannot change. */
    @Test
    void aCreditSaleWithNoPaymentIsEditedAndStaysCredit() {
        UUID oldId = RetailTestSupport.id(sellOn(yesterday, "credit", "1", 2_000));
        ResponseEntity<JsonNode> edited = edit(oldId, price(1, 2_500, "Wrong price typed"));
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(edited.getBody().get("payment_method").asString()).isEqualTo("credit");
        assertThat(edited.getBody().get("balance_minor").asLong()).isEqualTo(2_500);
        assertThat(edited.getBody().get("buyer_name").asString()).isEqualTo("Test Buyer 01");
        assertThat(edited.getBody().get("sale_date").asString()).isEqualTo(yesterday.toString());

        UUID second = RetailTestSupport.id(edited);
        Map<String, Object> method = Map.of(
                "reason", "Paid in cash after all",
                "payment_method", "cash",
                "lines", List.of(Map.of("line_no", 1)));
        ResponseEntity<JsonNode> refused = edit(second, method);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(refused)).isEqualTo("credit_method_fixed");
    }

    /** What the void refuses an edit refuses: a credit sale with a payment, a sale already voided, a sale already replaced. */
    @Test
    void whatTheVoidRefusesAnEditRefuses() {
        UUID credit = RetailTestSupport.id(sellOn(today, "credit", "1", 2_000));
        ResponseEntity<JsonNode> paid = api.postKeyed(
                "/sales/" + credit + "/payments",
                Map.of("amount_minor", 500, "method", "cash", "paid_on", today.toString()),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(paid.getStatusCode()).as("%s", paid.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> withPayment = edit(credit, price(1, 2_500, "Wrong price typed"));
        assertThat(withPayment.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(withPayment)).isEqualTo("sale_has_payments");

        UUID voided = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        api.post("/sales/" + voided + "/void", Map.of("reason", "Test mistake"), ADMIN);
        ResponseEntity<JsonNode> afterVoid = edit(voided, price(1, 2_500, "Wrong price typed"));
        assertThat(afterVoid.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(code(afterVoid)).isEqualTo("sale_voided");

        UUID replaced = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        assertThat(edit(replaced, price(1, 2_500, "Wrong price typed")).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> twice = edit(replaced, price(1, 2_600, "Wrong price again"));
        assertThat(twice.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(code(twice)).isEqualTo("sale_voided");
    }

    /** A sale with returns against it is refused, as the void refuses it. */
    @Test
    void aSaleWithReturnsIsRefused() {
        String settings = "core.settings.manage";
        String etag = api.get("/settings/capabilities", settings).getHeaders().getETag();
        ResponseEntity<JsonNode> on = api.call(
                org.springframework.http.HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("returns", true),
                settings,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(on.getStatusCode()).as("%s", on.getBody()).isEqualTo(HttpStatus.OK);
        UUID sale = RetailTestSupport.id(sellOn(today, "cash", "2", 2_000));
        String lineId = saleOf(sale).get("lines").get(0).get("id").asString();
        Map<String, Object> back = Map.of(
                "refund_method",
                "cash",
                "lines",
                List.of(Map.of("sale_line_id", lineId, "qty", "1", "reason", "defective", "disposition", "restock")));
        ResponseEntity<JsonNode> returned = api.postKeyed(
                "/sales/" + sale + "/returns",
                back,
                ADMIN + ",retail.sale.return,retail.cashbook.read",
                "*",
                UUID.randomUUID().toString());
        assertThat(returned.getStatusCode()).as("%s", returned.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> refused = edit(sale, price(1, 2_500, "Wrong price typed"));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(refused)).isEqualTo("sale_has_returns");
        assertThat(saleOf(sale).get("status").asString()).isEqualTo("completed");
    }

    /** The edit needs the permission to delete a sale and the permission to sell, at the sale's branch. */
    @Test
    void theEditNeedsTheVoidAndTheSalePermissionsAtTheBranch() {
        UUID sale = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        Map<String, Object> body = price(1, 2_500, "Wrong price typed");
        assertThat(edit(sale, body, SALES, UUID.randomUUID().toString()).getStatusCode())
                .as("a seller cannot delete sales")
                .isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> noSell =
                edit(sale, body, VOID_ONLY, UUID.randomUUID().toString());
        assertThat(noSell.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(code(noSell)).isEqualTo("permission_denied");
        ResponseEntity<JsonNode> elsewhere = api.postKeyed(
                "/sales/" + sale + "/edit",
                body,
                ADMIN,
                t.secondBranch().toString(),
                UUID.randomUUID().toString());
        assertThat(elsewhere.getStatusCode())
                .as("a sale at a branch out of scope is not found")
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(saleOf(sale).get("status").asString()).isEqualTo("completed");
    }

    /** An edit that changes nothing, names no such line or names one twice is refused, and no reason or a short one is refused. */
    @Test
    void anEditThatChangesNothingOrNamesNoLineIsRefused() {
        UUID sale = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        ResponseEntity<JsonNode> same = edit(sale, price(1, 2_000, "Nothing to change"));
        assertThat(same.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(same)).isEqualTo("nothing_changed");
        ResponseEntity<JsonNode> unknown = edit(sale, price(7, 2_500, "Wrong price typed"));
        assertThat(unknown.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        ResponseEntity<JsonNode> twice = edit(
                sale,
                Map.of(
                        "reason",
                        "Wrong price typed",
                        "lines",
                        List.of(Map.of("line_no", 1, "unit_price_minor", 2_500), Map.of("line_no", 1, "qty", "2"))));
        assertThat(twice.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(edit(sale, price(1, 2_500, "no")).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(edit(sale, Map.of("lines", List.of(Map.of("line_no", 1, "unit_price_minor", 2_500))))
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(saleOf(sale).get("status").asString()).isEqualTo("completed");
        assertThat(count(
                        "SELECT count(*) FROM retail_sales WHERE tenant_id = ? AND replaces_sale_id IS NOT NULL",
                        t.tenantId()))
                .isZero();
    }

    /** The same Idempotency-Key answers the same replacement and makes no second one. */
    @Test
    void theSameKeyMakesOneReplacement() {
        UUID sale = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        String key = UUID.randomUUID().toString();
        Map<String, Object> body = price(1, 2_500, "Wrong price typed");
        ResponseEntity<JsonNode> first = edit(sale, body, ADMIN, key);
        ResponseEntity<JsonNode> again = edit(sale, body, ADMIN, key);
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(again.getBody().get("id").asString())
                .isEqualTo(first.getBody().get("id").asString());
        assertThat(count(
                        "SELECT count(*) FROM retail_sales WHERE tenant_id = ? AND replaces_sale_id = ?",
                        t.tenantId(),
                        sale))
                .isEqualTo(1);
    }

    /** A replacement is a sale like any other: it can be edited again, and the chain keeps every step. */
    @Test
    void aReplacementCanBeEditedAgain() {
        UUID first = RetailTestSupport.id(sellOn(yesterday, "cash", "1", 2_000));
        UUID second = RetailTestSupport.id(edit(first, price(1, 2_500, "Wrong price typed")));
        ResponseEntity<JsonNode> third = edit(second, price(1, 2_400, "Still not right"));
        assertThat(third.getStatusCode()).as("%s", third.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(third.getBody().get("sale_date").asString()).isEqualTo(yesterday.toString());
        assertThat(third.getBody().get("edit").get("replaces_sale_id").asString())
                .isEqualTo(second.toString());
        assertThat(saleOf(second).get("status").asString()).isEqualTo("voided");
        assertThat(count(
                        "SELECT coalesce(sum(total_minor), 0) FROM retail_sales WHERE tenant_id = ? AND sale_date = ? AND status = 'completed'",
                        t.tenantId(),
                        java.sql.Date.valueOf(yesterday)))
                .isEqualTo(2_400);
        assertThat(stock()).isEqualTo("9.000");
    }

    // JUSTIFICATION-A3: the tests the review of #1012 asked for (banked day, no backdate, seller, provenance, limit,
    // refusals).

    /** Everything an administrator holds except the owner's permission to date an entry earlier than today (ADR-120). */
    static final String NOT_OWNER = java.util.Arrays.stream(ADMIN.split(","))
            .filter(p -> !p.equals("retail.entry.backdate"))
            .collect(java.util.stream.Collectors.joining(","));

    static final String TILL = ADMIN + ",retail.cashbook.read,retail.banking.record,retail.till.close";

    static final String SETTINGS = "core.settings.manage";

    void capability(String key) {
        String etag = api.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ResponseEntity<JsonNode> on = api.call(
                org.springframework.http.HttpMethod.PUT,
                "/settings/capabilities",
                Map.of(key, true),
                SETTINGS,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(on.getStatusCode()).as("%s", on.getBody()).isEqualTo(HttpStatus.OK);
    }

    UUID customer(String name) {
        return RetailTestSupport.id(api.post("/customers", Map.of("name", name), ADMIN));
    }

    /** A credit sale of the cable to a customer record, made yesterday. */
    UUID creditSale(UUID buyer, String qty, long price) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("sale_date", yesterday.toString());
        body.put("payment_method", "credit");
        body.put("customer_id", buyer);
        body.put("lines", List.of(Map.of("product_id", product, "qty", qty, "unit_price_minor", price)));
        ResponseEntity<JsonNode> r =
                api.postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    /** What the bank screen expects to be banked for a day. */
    JsonNode expectedOn(LocalDate day) {
        return api.get("/bankings/expected?branch_id=" + t.headOffice() + "&date=" + day, TILL)
                .getBody();
    }

    /** The cash book's row of a day. */
    JsonNode dailyRow(LocalDate day) {
        for (JsonNode d : api.get(
                        "/reports/cash/daily?branch_id=" + t.headOffice() + "&from=" + day + "&to=" + day, TILL)
                .getBody()
                .get("items")) {
            if (d.get("business_date").asString().equals(day.toString())) {
                return d;
            }
        }
        throw new AssertionError("no cash book row for " + day);
    }

    /**
     * The promise of the edit: a day whose till was counted and banked is never rewritten. Yesterday is banked, then its sale is
     * edited today: the edit succeeds, yesterday's cash takings, voids and expected cash and the banking are as they were, and
     * the difference is in today's takings and voids.
     */
    @Test
    void aDayAlreadyBankedIsNotRewrittenByAnEditMadeAfterwards() {
        UUID oldId = RetailTestSupport.id(sellOn(yesterday, "cash", "1", 2_000));
        Map<String, Object> bank = new LinkedHashMap<>();
        bank.put("branch_id", t.headOffice());
        bank.put("business_date", yesterday.toString());
        bank.put("amount_minor", 2_000);
        ResponseEntity<JsonNode> banked =
                api.postKeyed("/bankings", bank, TILL, "*", UUID.randomUUID().toString());
        assertThat(banked.getStatusCode()).as("%s", banked.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode expectedBefore = expectedOn(yesterday);
        JsonNode dailyBefore = dailyRow(yesterday);
        JsonNode bankingsBefore = api.get("/bankings", TILL).getBody().get("items");

        ResponseEntity<JsonNode> edited = edit(
                oldId,
                price(1, 2_500, "Wrong price typed"),
                TILL,
                UUID.randomUUID().toString());
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode expectedAfter = expectedOn(yesterday);
        for (String field : List.of("cash_takings_minor", "cash_expected_minor", "banked_so_far_minor")) {
            assertThat(expectedAfter.get(field)).as("expected " + field).isEqualTo(expectedBefore.get(field));
        }
        JsonNode dailyAfter = dailyRow(yesterday);
        for (String field : List.of("cash_takings_minor", "cash_sale_voids_minor")) {
            assertThat(dailyAfter.get(field)).as("daily " + field).isEqualTo(dailyBefore.get(field));
        }
        assertThat(api.get("/bankings", TILL).getBody().get("items")).isEqualTo(bankingsBefore);
        assertThat(expectedOn(today).get("cash_expected_minor").asLong())
                .as("today holds the difference: 2,500 taken less the 2,000 taken out")
                .isEqualTo(500);
    }

    /** An administrator who may not date an entry earlier than today can still edit a sale of an earlier day: it is a correction. */
    @Test
    void anAdministratorWithoutTheBackdatePermissionCanStillEditAnEarlierSale() {
        UUID oldId = RetailTestSupport.id(sellOn(yesterday, "cash", "1", 2_000));
        ResponseEntity<JsonNode> edited = edit(
                oldId,
                price(1, 2_500, "Wrong price typed"),
                NOT_OWNER,
                UUID.randomUUID().toString());
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(edited.getBody().get("sale_date").asString()).isEqualTo(yesterday.toString());
        assertThat(count(
                        "SELECT count(*) FROM audit_log WHERE action = 'retail.entry.backdated' AND tenant_id = ?",
                        t.tenantId()))
                .isZero();
    }

    /** The corrected sale keeps the original's seller, so the seller's own figures do not move to whoever edited. */
    @Test
    void theReplacementKeepsTheOriginalSellerAndTheVoidNamesTheEditor() {
        RetailTestSupport editor = new RetailTestSupport(http, t);
        UUID oldId = RetailTestSupport.id(sellOn(yesterday, "cash", "1", 2_000));
        ResponseEntity<JsonNode> edited = editor.postKeyed(
                "/sales/" + oldId + "/edit",
                price(1, 2_500, "Wrong price typed"),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID newId = RetailTestSupport.id(edited);
        String by = "SELECT %s FROM retail_sales WHERE id = ?";
        UUID seller = TestDatabase.owner()
                .sql(by.formatted("created_by"))
                .param(oldId)
                .query(UUID.class)
                .single();
        assertThat(seller).isNotEqualTo(editor.userId());
        assertThat(TestDatabase.owner()
                        .sql(by.formatted("created_by"))
                        .param(newId)
                        .query(UUID.class)
                        .single())
                .isEqualTo(seller);
        assertThat(TestDatabase.owner()
                        .sql(by.formatted("voided_by"))
                        .param(oldId)
                        .query(UUID.class)
                        .single())
                .isEqualTo(editor.userId());
    }

    /** A line the edit does not touch keeps how it was priced: an override and its reason stay, not an agreed price. */
    @Test
    void aLineLeftAloneKeepsItsPriceOverrideAndItsReason() {
        capability("price_lists");
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", product);
        line.put("qty", "1");
        line.put("unit_price_minor", 2_200);
        line.put("price_override_reason", "Regular buyer asked");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("sale_date", yesterday.toString());
        body.put("payment_method", "cash");
        body.put("lines", List.of(line));
        ResponseEntity<JsonNode> made = api.postKeyed(
                "/sales",
                body,
                ADMIN + ",retail.price.override",
                "*",
                UUID.randomUUID().toString());
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);
        Map<String, Object> method = Map.of(
                "reason", "Paid by mobile money",
                "payment_method", "mobile_money",
                "lines", List.of(Map.of("line_no", 1)));
        ResponseEntity<JsonNode> edited = edit(RetailTestSupport.id(made), method);
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode kept = edited.getBody().get("lines").get(0);
        assertThat(kept.get("unit_price_minor").asLong()).isEqualTo(2_200);
        assertThat(kept.get("price").get("source").asString()).isEqualTo("override");
        assertThat(kept.get("price").get("override_reason").asString()).isEqualTo("Regular buyer asked");
        assertThat(kept.get("price").get("resolved_unit_price_minor").asLong()).isEqualTo(2_000);
    }

    /**
     * A credit sale is edited against the buyer's limit as the new sale alone: the original is voided first, so a raise that the
     * limit allows once the old sale is gone is not refused, and one over the limit is, leaving the sale as it was.
     */
    @Test
    void aCreditEditIsHeldToTheBuyersLimitAsTheNewSaleAlone() {
        capability("customer_accounts");
        UUID buyer = customer("Test Buyer 03");
        int version = api.get("/customers/" + buyer + "/account", ADMIN)
                .getBody()
                .get("version")
                .asInt();
        ResponseEntity<JsonNode> limit = api.call(
                org.springframework.http.HttpMethod.PUT,
                "/customers/" + buyer + "/account",
                Map.of("credit_limit_minor", 3_000, "clear_terms_days", true),
                ADMIN + ",retail.credit.manage",
                "*",
                Map.of("If-Match", String.valueOf(version)));
        assertThat(limit.getStatusCode()).as("%s", limit.getBody()).isEqualTo(HttpStatus.OK);
        UUID sale = creditSale(buyer, "1", 2_000);

        ResponseEntity<JsonNode> within = edit(sale, price(1, 2_900, "Raised, still inside the limit"));
        assertThat(within.getStatusCode()).as("%s", within.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(within.getBody().get("balance_minor").asLong()).isEqualTo(2_900);

        UUID second = RetailTestSupport.id(within);
        ResponseEntity<JsonNode> over = edit(second, price(1, 3_500, "Raised above the limit"));
        assertThat(over.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(over)).isEqualTo("credit_limit_exceeded");
        assertThat(saleOf(second).get("status").asString()).isEqualTo("completed");
    }

    /** A sale brought in from the old records is refused. */
    @Test
    void anImportedSaleIsRefused() {
        UUID buyer = customer("Test Buyer 04");
        UUID id = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_sales (id, tenant_id, branch_id, sale_no, sale_date, payment_method, customer_id,
                            currency, total_minor, cost_total_minor, paid_minor, status, historical, created_by)
                        VALUES (?, ?, ?, ?, CAST(? AS date), 'credit', ?, 'UGX', 700, 0, 0, 'completed', true, gen_random_uuid())
                        """)
                .params(
                        id,
                        t.tenantId(),
                        t.headOffice(),
                        "RS9" + id.toString().substring(0, 7),
                        yesterday.toString(),
                        buyer)
                .update();
        ResponseEntity<JsonNode> refused = edit(id, price(1, 2_500, "Wrong price typed"));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(refused)).isEqualTo("sale_imported");
    }

    /** A credit sale whose unpaid part was written off is refused with the 409 the void gives. */
    @Test
    void aWrittenOffSaleIsRefused() {
        UUID sale = creditSale(customer("Test Buyer 05"), "1", 2_000);
        ResponseEntity<JsonNode> written = api.postKeyed(
                "/sales/" + sale + "/write-off",
                Map.of("reason", "Test buyer left town"),
                ADMIN + ",retail.credit.write_off,retail.credit.manage",
                "*",
                UUID.randomUUID().toString());
        assertThat(written.getStatusCode()).as("%s", written.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> refused = edit(sale, price(1, 2_500, "Wrong price typed"));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(code(refused)).isEqualTo("sale_written_off");
    }

    /** Every constraint V157 adds ends validated (none is NOT VALID). */
    @Test
    void theThreeConstraintsOfTheMigrationAreValidated() {
        assertThat(count("""
                        SELECT count(*) FROM pg_constraint
                         WHERE conrelid = 'retail_sales'::regclass AND convalidated
                           AND conname IN ('retail_sales_replaces_fkey', 'retail_sales_replacement_whole',
                                           'retail_sales_not_own_replacement')
                        """)).isEqualTo(3);
    }

    /** The database keeps a sale's link and money day as they were written. */
    @Test
    void theLinkAndTheMoneyDayCannotBeChanged() {
        UUID first = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        UUID second = RetailTestSupport.id(edit(first, price(1, 2_500, "Wrong price typed")));
        assertThatThrownBy(() -> TestDatabase.owner()
                        .sql("UPDATE retail_sales SET money_day = money_day - 1 WHERE id = ?")
                        .param(second)
                        .update())
                .hasStackTraceContaining("do not change");
        assertThatThrownBy(() -> TestDatabase.owner()
                        .sql("UPDATE retail_sales SET replaces_sale_id = NULL, money_day = NULL WHERE id = ?")
                        .param(second)
                        .update())
                .hasStackTraceContaining("do not change");
    }

    /**
     * Issue #1716: another sale has its sale number and goes on to the journal, whatever it sells. The edit waits for the sale
     * number and has not taken the numbering of the journal for its void.
     */
    @Test
    void anEditThatWaitsForTheSaleNumberLeavesTheJournalFree() throws Exception {
        editedWhileAnotherSaleHolds(NUMBER_LOCK, "retail_sale_no", "journal_no");
    }

    /** Issue #1716: nor does it hold the sale number, which a sale takes after its stock, while it waits for stock. */
    @Test
    void anEditThatWaitsForStockLeavesTheSaleNumberFree() throws Exception {
        editedWhileAnotherSaleHolds(
                "SELECT 1 FROM retail_stock_balances WHERE tenant_id = ? AND product_id = ? FOR UPDATE",
                product,
                "retail_sale_no");
    }

    static final String NUMBER_LOCK =
            "SELECT 1 FROM tenant_sequences WHERE tenant_id = ? AND sequence_key = ? FOR UPDATE";

    /** Edits a sale while another transaction holds {@code first} and then takes the numbering {@code next}: both finish. */
    void editedWhileAnotherSaleHolds(String sql, Object first, String next) throws Exception {
        UUID old = RetailTestSupport.id(sellOn(today, "cash", "1", 2_000));
        try (Connection sale = TestDatabase.ownerDataSource().getConnection()) {
            sale.setAutoCommit(false);
            HeldLocks.run(sale, sql, t.tenantId(), first);
            CompletableFuture<ResponseEntity<JsonNode>> sent =
                    HeldLocks.sentAndWaitingFor(sale, () -> edit(old, price(1, 2_500, "Wrong price typed")));
            HeldLocks.run(sale, NUMBER_LOCK, t.tenantId(), next);
            sale.commit();
            ResponseEntity<JsonNode> edited = sent.get(20, TimeUnit.SECONDS);
            assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        }
        assertThat(saleOf(old).get("status").asString()).isEqualTo("voided");
        assertThat(stock()).isEqualTo("9.000");
    }

    /** A refused edit uses up no sale number: the next sale has the number after the last one. */
    @Test
    void aRefusedEditLeavesNoGapInTheSaleNumbers() {
        JsonNode sold = sellOn(today, "cash", "1", 2_000).getBody();
        UUID sale = UUID.fromString(sold.get("id").asString());
        ResponseEntity<JsonNode> refused = edit(
                sale, Map.of("reason", "Sold a hundred", "lines", List.of(Map.of("line_no", 1, "qty", "100"))));
        assertThat(code(refused)).isEqualTo("insufficient_stock");
        assertThat(numberOf(sellOn(today, "cash", "1", 2_000).getBody())).isEqualTo(numberOf(sold) + 1);
    }

    static int numberOf(JsonNode sale) {
        return Integer.parseInt(sale.get("sale_no").asString().substring(2));
    }
}
