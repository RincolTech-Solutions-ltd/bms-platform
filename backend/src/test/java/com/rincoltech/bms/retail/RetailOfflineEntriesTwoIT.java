package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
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
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * The second slice of issue #1055 (ADR-152, FR-RET-112, NFR-OFF-14): a payment on a credit sale and on a customer's account,
 * the reversal of an account payment, a price change, an advance and its repayment, each kept on a phone with no network
 * and sent later under its own Idempotency-Key. Each is recorded once however often it is sent (a lost answer, a duplicate
 * send from a second tab), keeps the day it was made, never dated again by the day it arrives, and a refusal of one keeps
 * nothing under its key, so the others go on. Fabricated names and amounts.
 */
class RetailOfflineEntriesTwoIT extends IntegrationTest {

    static final String SETTINGS = "core.settings.manage";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("offline-entries-two", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("OFF2-1", 600, 1_000);
        cb.api.importedBalance(hq, product, "100");
    }

    static LocalDate today() {
        return LocalDate.now(BusinessClock.DEFAULT_ZONE);
    }

    /** The offline block of an entry made {@code hoursAgo} hours ago, last online an hour before that. */
    static Map<String, Object> offline(long hoursAgo) {
        Instant at = Instant.now().minus(Duration.ofHours(hoursAgo));
        return Map.of(
                "occurred_at",
                at.toString(),
                "online_as_of",
                at.minus(Duration.ofHours(1)).toString());
    }

    /** The day the entry in {@code sent} was made, from the time it carries: a second look at the clock may be a day on (#1627). */
    static LocalDate dayOf(Map<String, Object> sent) {
        String at = ((Map<?, ?>) sent.get("offline")).get("occurred_at").toString();
        return LocalDate.ofInstant(Instant.parse(at), BusinessClock.DEFAULT_ZONE);
    }

    /** The offline block of an entry made at noon on {@code day}, last online an hour before. */
    static Map<String, Object> offlineOn(LocalDate day) {
        Instant at = day.atTime(12, 0).atZone(BusinessClock.DEFAULT_ZONE).toInstant();
        return Map.of(
                "occurred_at",
                at.toString(),
                "online_as_of",
                at.minus(Duration.ofHours(1)).toString());
    }

    /** The rule "when the buyer pays" (ADR-043) for every sale. */
    void countedWhenPaid() {
        capability(Map.of("credit_sale_recognition", "on_payment"));
        TestDatabase.owner()
                .sql("UPDATE tenant_settings SET settings = jsonb_set(settings,"
                        + " '{module_groups,retail,credit_recognition_effective_from}', '\"1970-01-01\"'::jsonb)"
                        + " WHERE tenant_id = ?")
                .param(t.tenantId())
                .update();
    }

    ResponseEntity<JsonNode> post(String path, Object body, String key) {
        return cb.api.postKeyed(path, body, ALL, "*", key);
    }

    long count(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    void capability(Map<String, Object> body) {
        String etag =
                cb.api.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ResponseEntity<JsonNode> r =
                cb.api.call(HttpMethod.PUT, "/settings/capabilities", body, SETTINGS, "*", Map.of("If-Match", etag));
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
    }

    /** A credit sale of three pieces, 3,000, dated {@code daysAgo} days back, to a buyer by name or from the list. */
    UUID creditSale(int daysAgo, UUID customer) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("sale_date", today().minusDays(daysAgo).toString());
        body.put("payment_method", "credit");
        if (customer == null) {
            body.put("buyer_name", "Test Buyer 1055");
        } else {
            body.put("customer_id", customer);
        }
        body.put("lines", List.of(Map.of("product_id", product, "qty", "3")));
        ResponseEntity<JsonNode> r = post("/sales", body, CashbookTestSupport.key());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    @Test
    void FR_RET_112_aSalePaymentKeptOfflineKeepsTheDayItWasTakenAndIsRecordedOnce() {
        UUID sale = creditSale(3, null);
        String key = UUID.randomUUID().toString();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("amount_minor", 1_000);
        body.put("method", "cash");
        body.put("offline", offline(30));

        ResponseEntity<JsonNode> first = post("/sales/" + sale + "/payments", body, key);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(first.getBody().get("payment").get("paid_on").asString())
                .as("dated the day it was taken on the phone, not the day it arrived")
                .isEqualTo(dayOf(body).toString());

        // The answer was lost: the phone sends it again, a later try with another offline block (NFR-OFF-14): the same
        // answer.
        Map<String, Object> again = new LinkedHashMap<>(body);
        again.put("offline", offline(29));
        ResponseEntity<JsonNode> retry = post("/sales/" + sale + "/payments", again, key);
        assertThat(retry.getStatusCode()).as("%s", retry.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(retry.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(count(
                        "SELECT count(*) FROM retail_sale_payments WHERE tenant_id = ? AND sale_id = ?",
                        t.tenantId(),
                        sale))
                .isEqualTo(1);
        assertThat(cb.auditPayloads("retail.entry.recorded_offline"))
                .anySatisfy(a -> assertThat(a).contains("retail.sale_payment"));
    }

    @Test
    void FR_RET_112_aPaymentKeptOfflineIsRefusedPlainlyAndKeepsNothingUnderItsKey() {
        UUID sale = creditSale(2, null);
        String key = UUID.randomUUID().toString();
        Map<String, Object> tooMuch = new LinkedHashMap<>();
        tooMuch.put("amount_minor", 9_000);
        tooMuch.put("method", "cash");
        tooMuch.put("offline", offline(5));
        ResponseEntity<JsonNode> refused = post("/sales/" + sale + "/payments", tooMuch, key);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("payment_exceeds_balance");
        // Nothing was kept under the key: the same request sent again is judged again, never replayed.
        ResponseEntity<JsonNode> again = post("/sales/" + sale + "/payments", tooMuch, key);
        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isNull();
        assertThat(count("SELECT count(*) FROM idempotency_keys WHERE tenant_id = ? AND key = ?", t.tenantId(), key))
                .isZero();

        // Fixed on the phone, it goes under a new key; a different payment of the same sale was never held up by it.
        Map<String, Object> fixed = new LinkedHashMap<>(tooMuch);
        fixed.put("amount_minor", 3_000);
        ResponseEntity<JsonNode> sent =
                post("/sales/" + sale + "/payments", fixed, UUID.randomUUID().toString());
        assertThat(sent.getStatusCode()).as("%s", sent.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sent.getBody().get("sale_balance_minor").asLong()).isZero();
    }

    @Test
    void FR_RET_112_anAccountPaymentAndItsReversalKeptOfflineAreEachRecordedOnce() {
        capability(Map.of("customer_accounts", true));
        UUID buyer = RetailTestSupport.id(cb.api.post("/customers", Map.of("name", "Test Buyer 1055"), ALL));
        creditSale(2, buyer);
        String key = UUID.randomUUID().toString();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("amount_minor", 1_000);
        body.put("method", "mobile_money");
        body.put("offline", offline(26));

        ResponseEntity<JsonNode> first = post("/customers/" + buyer + "/payments", body, key);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(first.getBody().get("paid_on").asString())
                .isEqualTo(dayOf(body).toString());
        UUID receipt = RetailTestSupport.id(first);

        // A duplicate send (a second tab, a reload) under the same key: the same receipt, never a second one.
        ResponseEntity<JsonNode> duplicate = post("/customers/" + buyer + "/payments", body, key);
        assertThat(duplicate.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(RetailTestSupport.id(duplicate)).isEqualTo(receipt);
        assertThat(count(
                        "SELECT count(*) FROM retail_account_payments WHERE tenant_id = ? AND customer_id = ?",
                        t.tenantId(),
                        buyer))
                .isEqualTo(1);

        // The reversal kept offline has no day: it goes as sent online, once under its key.
        String reverseKey = UUID.randomUUID().toString();
        Map<String, Object> reason = Map.of("reason", "Entered by mistake");
        ResponseEntity<JsonNode> reversed =
                post("/customers/" + buyer + "/payments/" + receipt + "/reverse", reason, reverseKey);
        assertThat(reversed.getStatusCode()).as("%s", reversed.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(reversed.getBody().get("status").asString()).isEqualTo("reversed");
        ResponseEntity<JsonNode> again =
                post("/customers/" + buyer + "/payments/" + receipt + "/reverse", reason, reverseKey);
        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
    }

    @Test
    void FR_RET_112_aPriceChangeKeptOfflineIsMadeOnceAndAStaleOneIsRefusedPlainly() {
        String etag = cb.api.get("/products/" + product, ALL).getHeaders().getETag();
        String key = UUID.randomUUID().toString();
        Map<String, Object> body = Map.of("sell_minor", 1_200, "reason", "New price from the supplier");
        ResponseEntity<JsonNode> first = cb.api.call(
                HttpMethod.POST,
                "/products/" + product + "/prices",
                body,
                ALL,
                "*",
                Map.of("If-Match", etag, "Idempotency-Key", key));
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(first.getBody().get("sell_minor").asLong()).isEqualTo(1_200);

        // The answer was lost: sent again with the same version and key, it is answered once, never a version clash.
        ResponseEntity<JsonNode> retry = cb.api.call(
                HttpMethod.POST,
                "/products/" + product + "/prices",
                body,
                ALL,
                "*",
                Map.of("If-Match", etag, "Idempotency-Key", key));
        assertThat(retry.getStatusCode()).as("%s", retry.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(retry.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(count(
                        "SELECT count(*) FROM retail_price_history WHERE tenant_id = ? AND product_id = ?"
                                + " AND source = 'manual'",
                        t.tenantId(),
                        product))
                .isEqualTo(1);

        // Another phone's change made against the old version arrives later: refused, so its maker looks at it again.
        ResponseEntity<JsonNode> stale = cb.api.call(
                HttpMethod.POST,
                "/products/" + product + "/prices",
                Map.of("sell_minor", 1_100, "reason", "Older change"),
                ALL,
                "*",
                Map.of("If-Match", etag, "Idempotency-Key", UUID.randomUUID().toString()));
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(stale.getBody().get("code").asString()).isEqualTo("version_conflict");
    }

    @Test
    void FR_RET_112_anAdvanceAndItsRepaymentKeptOfflineKeepTheirDayAndAreRecordedOnce() {
        UUID owner = cb.party("Test Owner 1055", "owner");
        String key = UUID.randomUUID().toString();
        Map<String, Object> advance = new LinkedHashMap<>();
        advance.put("branch_id", hq);
        advance.put("party_id", owner);
        advance.put("principal_minor", 50_000);
        advance.put("offline", offline(27));
        ResponseEntity<JsonNode> made = post("/advances", advance, key);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(made.getBody().get("business_date").asString())
                .isEqualTo(dayOf(advance).toString());
        UUID id = RetailTestSupport.id(made);
        ResponseEntity<JsonNode> again = post("/advances", advance, key);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(RetailTestSupport.id(again)).isEqualTo(id);
        assertThat(count("SELECT count(*) FROM retail_advances WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);

        String repayKey = UUID.randomUUID().toString();
        Map<String, Object> repay = new LinkedHashMap<>();
        repay.put("branch_id", hq);
        repay.put("amount_minor", 20_000);
        repay.put("method", "cash");
        repay.put("offline", offline(3));
        ResponseEntity<JsonNode> paid = post("/advances/" + id + "/repayments", repay, repayKey);
        assertThat(paid.getStatusCode()).as("%s", paid.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(paid.getBody().get("paid_on").asString())
                .isEqualTo(dayOf(repay).toString());
        ResponseEntity<JsonNode> twice = post("/advances/" + id + "/repayments", repay, repayKey);
        assertThat(twice.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");

        // A repayment of more than is owed is refused and keeps nothing; the next one, under its own key, still goes.
        Map<String, Object> tooMuch = new LinkedHashMap<>(repay);
        tooMuch.put("amount_minor", 40_000);
        ResponseEntity<JsonNode> refused = post(
                "/advances/" + id + "/repayments", tooMuch, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("repayment_exceeds_balance");
        ResponseEntity<JsonNode> rest =
                post("/advances/" + id + "/repayments", repay, UUID.randomUUID().toString());
        assertThat(rest.getStatusCode()).as("%s", rest.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(rest.getBody().get("balance_minor").asLong()).isEqualTo(10_000);
        assertThat(cb.auditPayloads("retail.entry.recorded_offline"))
                .anySatisfy(a -> assertThat(a).contains("retail.advance_repayment"));
    }

    @Test
    void FR_RET_112_underWhenTheBuyerPaysAnOfflinePaymentKeepsYesterdayButNotAnOlderDayForACashier() {
        countedWhenPaid();
        UUID sale = creditSale(4, null);
        LocalDate yesterday = today().minusDays(1);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("amount_minor", 1_000);
        body.put("method", "cash");
        body.put("offline", offlineOn(yesterday));
        ResponseEntity<JsonNode> kept =
                cb.api.postKeyed("/sales/" + sale + "/payments", body, CashbookTestSupport.CASHIER, "*", key());
        assertThat(kept.getStatusCode()).as("%s", kept.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(kept.getBody().get("payment").get("paid_on").asString())
                .as("taken with no data yesterday, sent today: never refused as backdated, never re-dated")
                .isEqualTo(yesterday.toString());

        // ADR-152 decision 2: the offline block is the client's word, so an older day is the owner's (a crafted block
        // from an online caller cannot move a payment into an earlier period).
        Map<String, Object> older = new LinkedHashMap<>(body);
        older.put("offline", offlineOn(today().minusDays(3)));
        ResponseEntity<JsonNode> refused =
                cb.api.postKeyed("/sales/" + sale + "/payments", older, CashbookTestSupport.CASHIER, "*", key());
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().toString()).contains("backdated_payment");
        ResponseEntity<JsonNode> owner = post("/sales/" + sale + "/payments", older, key());
        assertThat(owner.getStatusCode()).as("%s", owner.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(owner.getBody().get("payment").get("paid_on").asString())
                .isEqualTo(today().minusDays(3).toString());
    }

    @Test
    void FR_RET_112_underWhenTheBuyerPaysAnOfflineAccountPaymentKeepsYesterdayButNotAnOlderDayForACashier() {
        capability(Map.of("customer_accounts", true));
        countedWhenPaid();
        UUID buyer = RetailTestSupport.id(cb.api.post("/customers", Map.of("name", "Test Buyer 1056"), ALL));
        creditSale(4, buyer);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("amount_minor", 1_000);
        body.put("method", "cash");
        body.put("offline", offlineOn(today().minusDays(1)));
        ResponseEntity<JsonNode> kept =
                cb.api.postKeyed("/customers/" + buyer + "/payments", body, CashbookTestSupport.CASHIER, "*", key());
        assertThat(kept.getStatusCode()).as("%s", kept.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(kept.getBody().get("paid_on").asString())
                .isEqualTo(today().minusDays(1).toString());

        Map<String, Object> older = new LinkedHashMap<>(body);
        older.put("offline", offlineOn(today().minusDays(3)));
        ResponseEntity<JsonNode> refused =
                cb.api.postKeyed("/customers/" + buyer + "/payments", older, CashbookTestSupport.CASHIER, "*", key());
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().toString()).contains("backdated_payment");
        ResponseEntity<JsonNode> owner = post("/customers/" + buyer + "/payments", older, key());
        assertThat(owner.getStatusCode()).as("%s", owner.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(owner.getBody().get("paid_on").asString())
                .isEqualTo(today().minusDays(3).toString());
    }

    /**
     * Review of #1057: the list the phone keeps for selling (GET /retail/products with a branch, as the offline catalogue
     * reads it) carries each item's own version and base selling price, so a price change made offline from that copy is
     * sent with the version the server has and compared with the item's own price, never a branch's or a list's.
     */
    @Test
    void FR_RET_112_thePhonesItemCopyCarriesTheItemsVersionAndBasePrice() {
        ResponseEntity<JsonNode> one = cb.api.get("/products/" + product, ALL);
        ResponseEntity<JsonNode> page =
                cb.api.get("/products?branch_id=" + hq + "&active=true&limit=200", CashbookTestSupport.CASHIER);
        assertThat(page.getStatusCode()).as("%s", page.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode copy = null;
        for (JsonNode item : page.getBody().get("items")) {
            if (item.get("id").asString().equals(product.toString())) {
                copy = item;
            }
        }
        assertThat(copy).as("the item in the phone's copy").isNotNull();
        assertThat(copy.get("version").asInt())
                .isEqualTo(one.getBody().get("version").asInt());
        assertThat(copy.get("sell_minor").asLong()).isEqualTo(1_000);
        assertThat(one.getHeaders().getETag())
                .isEqualTo("\"" + copy.get("version").asInt() + "\"");
    }

    static String key() {
        return CashbookTestSupport.key();
    }
}
