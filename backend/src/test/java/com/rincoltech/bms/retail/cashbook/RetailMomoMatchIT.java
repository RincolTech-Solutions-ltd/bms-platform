package com.rincoltech.bms.retail.cashbook;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1147 (ADR-175, FR-RET-124) on a fixed clock, 15 Dec 2026 at 09:00 in Kampala: {@code POST /retail/momo-match}
 * matches a pasted mobile money statement to the shop's sales: a mobile money sale is matched, a cash sale of the same
 * amount to the sender's number is a suspected wrong method (a buyer of the same name alone is not), a payment with nothing to match is unmatched, and a mobile money sale with no
 * payment is listed as not on the statement. Nothing is stored. Fabricated statement, names and amounts.
 */
@Import(RetailMomoMatchIT.FixedClock.class)
class RetailMomoMatchIT extends IntegrationTest {

    /** 2026-12-15 09:00 in Kampala. */
    static final Instant NOW = Instant.parse("2026-12-15T06:00:00Z");

    static final LocalDate TODAY = LocalDate.of(2026, 12, 15);

    @TestConfiguration
    static class FixedClock {
        @Bean
        @Primary
        Clock fixedClock() {
            return Clock.fixed(NOW, ZoneOffset.UTC);
        }
    }

    @Autowired
    TestRestTemplate http;

    @Autowired
    BusinessClock clock;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;

    @BeforeEach
    void setUp() {
        assertThat(clock.today(BusinessClock.DEFAULT_ZONE)).isEqualTo(TODAY);
        t = TestDatabase.tenant("cb-momo", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("SOAP-1", 1_000, 1_500);
        cb.api.stockUp(hq, product, "100");
    }

    static String sms(long amount, String name, String phone, String time, String id) {
        return "Y'ello. You have received UGX " + String.format(java.util.Locale.ROOT, "%,d", amount) + " from " + name
                + " (" + phone + ") on"
                + " 2026-12-15 " + time + ". Reason: goods. Your new balance: UGX 500,000. Financial Transaction Id: "
                + id
                + ".";
    }

    ResponseEntity<JsonNode> match(String text, String perms) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("text", text);
        return cb.post("/momo-match", body, perms);
    }

    static List<String> statuses(JsonNode lines) {
        List<String> out = new ArrayList<>();
        lines.forEach(n -> out.add(n.get("status").asString()));
        return out;
    }

    @Test
    void frRet124_aStatementIsMatchedToTheShopsSalesAndACashSaleOfAPaymentIsAWrongMethod() {
        ResponseEntity<JsonNode> momo = cb.sale(hq, "mobile_money", product, "2", TODAY);
        // A cash sale is a suspected wrong method only when more than the amount and the day agree: here the customer's
        // number. A shared name alone is never enough, so a cash sale to a buyer named like the sender is not offered.
        UUID buyer = RetailTestSupport.id(
                cb.api.post("/customers", Map.of("name", "Sample Customer 02", "contact", "+256700000102"), ALL));
        Map<String, Object> toCustomer = new LinkedHashMap<>();
        toCustomer.put("branch_id", hq);
        toCustomer.put("payment_method", "cash");
        toCustomer.put("sale_date", TODAY.toString());
        toCustomer.put("customer_id", buyer);
        toCustomer.put("lines", List.of(Map.of("product_id", product, "qty", "1")));
        ResponseEntity<JsonNode> cash = cb.post("/sales", toCustomer, ALL);
        Map<String, Object> named = new LinkedHashMap<>(toCustomer);
        named.remove("customer_id");
        named.put("buyer_name", "Test Buyer Two");
        cb.post("/sales", named, ALL);
        // Another cash sale of the same amount with no name or phone: the one with the number is the one offered.
        cb.sale(hq, "cash", product, "1", TODAY);
        ResponseEntity<JsonNode> notPaid = cb.sale(hq, "mobile_money", product, "3", TODAY);
        long before = TestDatabase.owner()
                .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(Long.class)
                .single();
        String text = String.join(
                "\n\n",
                sms(3_000, "TEST BUYER ONE", "256700000101", "08:10:00", "50000000101"),
                sms(1_500, "TEST BUYER TWO", "256700000102", "08:20:00", "50000000102"),
                sms(9_000, "TEST BUYER THREE", "256700000103", "08:30:00", "50000000103"),
                "You have sent UGX 2,000 to TEST SUPPLIER 01 on 2026-12-15 08:40. Transaction Id: 50000000104.");

        ResponseEntity<JsonNode> r = match(text, ALL);

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getHeaders().getCacheControl()).contains("no-store");
        JsonNode body = r.getBody();
        assertThat(body.get("format").asString()).isEqualTo("sms");
        assertThat(body.get("from").asString()).isEqualTo(TODAY.toString());
        assertThat(body.get("matched").asInt()).isEqualTo(1);
        assertThat(body.get("wrong_method").asInt()).isEqualTo(1);
        assertThat(body.get("unmatched").asInt()).isEqualTo(1);
        JsonNode lines = body.get("lines");
        assertThat(statuses(lines)).containsExactly("matched", "wrong_method", "unmatched");
        JsonNode matched = lines.get(0);
        assertThat(matched.get("record").get("kind").asString()).isEqualTo("sale");
        assertThat(matched.get("record").get("id").asString())
                .isEqualTo(RetailTestSupport.id(momo).toString());
        assertThat(matched.get("record").get("method").asString()).isEqualTo("mobile_money");
        assertThat(matched.get("provider").asString()).isEqualTo("mtn");
        assertThat(matched.get("transaction_id").asString()).isEqualTo("50000000101");
        // The sender's number leaves masked: the last four digits only.
        assertThat(matched.get("sender_phone").asString()).endsWith("0101").doesNotContain("700000");
        JsonNode wrong = lines.get(1);
        assertThat(wrong.get("record").get("id").asString())
                .isEqualTo(RetailTestSupport.id(cash).toString());
        assertThat(wrong.get("record").get("method").asString()).isEqualTo("cash");
        List<String> wrongReasons = new ArrayList<>();
        wrong.get("reasons").forEach(n -> wrongReasons.add(n.asString()));
        assertThat(wrongReasons).contains("phone");
        assertThat(lines.get(2).has("record")).isFalse();
        assertThat(body.get("not_on_statement")).hasSize(1);
        assertThat(body.get("not_on_statement").get(0).get("id").asString())
                .isEqualTo(RetailTestSupport.id(notPaid).toString());
        assertThat(body.get("skipped")).hasSize(1);
        assertThat(body.get("skipped").get(0).get("reason").asString()).isEqualTo("not_money_in");
        assertThat(body.get("skipped").get(0).get("line").asInt()).isEqualTo(7);
        // A read: nothing is written, not even an audit row.
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(before);
    }

    @Test
    void frRet124_aCreditSalesMobileMoneyPaymentIsMatchedToo() {
        ResponseEntity<JsonNode> credit = cb.sale(hq, "credit", product, "4", TODAY);
        UUID sale = RetailTestSupport.id(credit);
        ResponseEntity<JsonNode> first = cb.pay(sale, 2_500, "mobile_money", TODAY);
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> second = cb.pay(sale, 2_500, "mobile_money", TODAY);
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String firstId = first.getBody().get("payment").get("id").asString();
        String secondId = second.getBody().get("payment").get("id").asString();

        JsonNode body = match(sms(2_500, "TEST BUYER 01", "256700000105", "08:50:00", "50000000105"), ALL)
                .getBody();

        assertThat(statuses(body.get("lines"))).containsExactly("matched");
        JsonNode record = body.get("lines").get(0).get("record");
        assertThat(record.get("kind").asString()).isEqualTo("credit_payment");
        // Two payments on one credit sale are two records: each its own id, both naming the sale to open.
        assertThat(record.get("id").asString()).isIn(firstId, secondId);
        assertThat(record.get("sale_id").asString()).isEqualTo(sale.toString());
        JsonNode left = body.get("not_on_statement");
        assertThat(left).hasSize(1);
        assertThat(left.get(0).get("id").asString())
                .isIn(firstId, secondId)
                .isNotEqualTo(record.get("id").asString());
        assertThat(left.get(0).get("sale_id").asString()).isEqualTo(sale.toString());
    }

    // JUSTIFICATION-A3: the fourth PR 1175 review asked whether a voided credit payment could read "In the books".
    @Test
    void frRet124_aCreditSalesPaymentCannotBeVoidedSoItStaysAReceivedRecord() {
        UUID sale = RetailTestSupport.id(cb.sale(hq, "credit", product, "2", TODAY));
        assertThat(cb.pay(sale, 3_000, "mobile_money", TODAY).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        // A payment on a credit sale has no status: its table is append-only and a credit sale with payments cannot be
        // voided, so no void or status filter applies to it (a payment from a payment on account is left out, and the
        // payment on account is read while posted).
        ResponseEntity<JsonNode> voided =
                cb.post("/sales/" + sale + "/void", Map.of("reason", "Test void of a paid credit sale"), ALL);
        assertThat(voided.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(voided.getBody().get("code").asString()).isEqualTo("sale_has_payments");

        JsonNode body = match(sms(3_000, "TEST BUYER 01", "256700000106", "08:55:00", "50000000106"), ALL)
                .getBody();

        assertThat(statuses(body.get("lines"))).containsExactly("matched");
        JsonNode record = body.get("lines").get(0).get("record");
        assertThat(record.get("kind").asString()).isEqualTo("credit_payment");
        assertThat(record.get("sale_id").asString()).isEqualTo(sale.toString());
    }

    // JUSTIFICATION-A3: the seventh PR 1175 review: the sales port reads no cash payment, so none is ever offered.
    @Test
    void frRet124_aCashPaymentOnACreditSaleIsNeverReadNorOffered() {
        UUID sale = RetailTestSupport.id(cb.sale(hq, "credit", product, "2", TODAY));
        assertThat(cb.pay(sale, 3_000, "cash", TODAY).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode body = match(sms(3_000, "TEST BUYER 01", "256700000108", "09:05:00", "50000000108"), ALL)
                .getBody();

        // Only a cash sale can be a suspected wrong method: a cash payment is neither matched nor missing.
        assertThat(statuses(body.get("lines"))).containsExactly("unmatched");
        assertThat(body.get("lines").get(0).has("record")).isFalse();
        assertThat(body.get("not_on_statement")).isEmpty();
    }

    // JUSTIFICATION-A3: the sixth PR 1175 review asked whether an edited sale shows matched on a second check.
    @Test
    void frRet124_aSaleEditedFromCashToMobileMoneyIsMatchedWhenTheCheckIsRunAgain() {
        LocalDate yesterday = TODAY.minusDays(1);
        UUID original = RetailTestSupport.id(cb.sale(hq, "cash", product, "2", yesterday));
        String text = "You have received UGX 3,000 from TEST BUYER ONE (256700000107) on " + yesterday
                + " 17:40. Transaction Id: 50000000401.";
        // Before the edit the cash sale is no match: no number agrees and it was entered long after the payment.
        JsonNode first = match(text, ALL).getBody();
        assertThat(statuses(first.get("lines"))).containsExactly("unmatched");

        // Edited today: the replacement keeps yesterday's sale date and carries today as its money day.
        Map<String, Object> toMobile = Map.of(
                "reason", "Paid by mobile money",
                "payment_method", "mobile_money",
                "lines", List.of(Map.of("line_no", 1)));
        ResponseEntity<JsonNode> edited = cb.post("/sales/" + original + "/edit", toMobile, ALL);
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID replacement = RetailTestSupport.id(edited);
        assertThat(edited.getBody().get("edit").get("money_day").asString()).isEqualTo(TODAY.toString());

        JsonNode again = match(text, ALL).getBody();

        // The edit is read on the day the buyer paid; the voided original is never read.
        assertThat(statuses(again.get("lines"))).containsExactly("matched");
        JsonNode record = again.get("lines").get(0).get("record");
        assertThat(record.get("id").asString()).isEqualTo(replacement.toString());
        assertThat(record.get("method").asString()).isEqualTo("mobile_money");
        assertThat(again.get("not_on_statement")).isEmpty();
    }

    // JUSTIFICATION-A3: the cross-tenant check the PR 1175 review asked for on this route.
    @Test
    void frRet124_anotherBusinessNeverSeesTheseSalesAndCannotNameThisShop() {
        cb.sale(hq, "mobile_money", product, "2", TODAY);
        TestDatabase.Fixture other = TestDatabase.tenant("cb-momo-other", false, true);
        CashbookTestSupport them = new CashbookTestSupport(http, other);
        String text = sms(3_000, "TEST BUYER ONE", "256700000101", "08:10:00", "50000000301");

        Map<String, Object> own = new LinkedHashMap<>();
        own.put("branch_id", other.headOffice());
        own.put("text", text);
        ResponseEntity<JsonNode> r = them.post("/momo-match", own, ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(statuses(r.getBody().get("lines"))).containsExactly("unmatched");
        assertThat(r.getBody().get("not_on_statement")).isEmpty();

        Map<String, Object> ours = new LinkedHashMap<>();
        ours.put("branch_id", hq);
        ours.put("text", text);
        // As on every cash book route (issue #257): to a caller over every branch this shop is an unknown id, the 422
        // field
        // problem unknown_branch; to a caller scoped to its own shop, 404. Neither says anything of the sales.
        ResponseEntity<JsonNode> foreign = them.post("/momo-match", ours, ALL);
        assertThat(foreign.getStatusCode()).as("%s", foreign.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(foreign.getBody().get("errors").get(0).get("code").asString())
                .isEqualTo("unknown_branch");
        assertThat(foreign.getBody().has("lines")).isFalse();
        ResponseEntity<JsonNode> scoped =
                them.post("/momo-match", ours, ALL, other.headOffice().toString());
        assertThat(scoped.getStatusCode()).as("%s", scoped.getBody()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(scoped.getBody().get("code").asString()).isEqualTo("unknown_branch");
    }

    @Test
    void frRet124_onlyTheTillMayMatchAndAnEmptyOrTooLongStatementIsRefused() {
        String sellerWithRead = RetailTestSupport.SALES + ",retail.cashbook.read";
        assertThat(match(sms(1_500, "TEST BUYER ONE", "256700000101", "08:10:00", "1"), sellerWithRead)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(match(sms(1_500, "TEST BUYER ONE", "256700000101", "08:10:00", "1"), RetailTestSupport.SALES)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);

        String longAgo =
                "You have received UGX 1,000 from TEST BUYER ONE on 2026-09-01 09:00. Transaction Id: 50000000201.";
        ResponseEntity<JsonNode> tooLong =
                match(longAgo + "\n" + sms(1_000, "TEST BUYER ONE", "256700000101", "08:10:00", "50000000202"), ALL);
        assertThat(tooLong.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(tooLong.getBody().get("code").asString()).isEqualTo("statement_too_long");

        JsonNode nothing = match("Hello, see you tomorrow", ALL).getBody();
        assertThat(nothing.get("lines")).isEmpty();
        assertThat(nothing.has("from")).isFalse();
        assertThat(nothing.get("skipped").get(0).get("reason").asString()).isEqualTo("unreadable");
    }
}
