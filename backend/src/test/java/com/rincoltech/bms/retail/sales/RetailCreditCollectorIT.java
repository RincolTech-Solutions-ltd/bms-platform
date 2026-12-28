package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.MovableClock;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import com.rincoltech.bms.testsupport.WithoutIds;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * The credit collector (issue #1151, ADR-179, FR-RET-126) over HTTP on the movable clock, set to 17 Dec 2026 at 10:00 in Kampala: who
 * to chase first, the buyer's yes for their number, the reminder written from the records, one reminder in three days, and
 * promises kept by a payment, replaced or cancelled; the owner's permission only and one business only. Fabricated names,
 * numbers and amounts.
 */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
class RetailCreditCollectorIT extends IntegrationTest {

    /** 2026-12-17 10:00 in Kampala. */
    static final Instant NOW = Instant.parse("2026-12-17T07:00:00Z");

    static final LocalDate TODAY = LocalDate.of(2026, 12, 17);

    /** The administrator column with the owner's credit permission. */
    static final String OWNER = ADMIN + ",retail.credit.manage";

    @Autowired
    TestRestTemplate http;

    @Autowired
    BusinessClock clock;

    /** The application's clock, moved forward between steps, so a payment is recorded after a promise as in a shop. */
    @Autowired
    MovableClock time;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID hq;
    /** Cost 600, sell 1,000 per piece. */
    UUID product;

    @BeforeEach
    void setUp() {
        time.set(NOW);
        assertThat(clock.today(BusinessClock.DEFAULT_ZONE)).isEqualTo(TODAY);
        t = TestDatabase.tenant("collector", false, true);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        product = api.product("COL-1", 600, 1_000);
        api.stockUp(hq, product, "10000");
    }

    UUID buyer(String name, String contact) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("name", name);
        if (contact != null) {
            body.put("contact", contact);
        }
        ResponseEntity<JsonNode> r = api.post("/customers", body, OWNER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    /** A credit sale of {@code qty} pieces (1,000 each) to {@code customer} on {@code day}, due on {@code due}. */
    UUID creditSale(UUID customer, String qty, LocalDate day, LocalDate due) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("payment_method", "credit");
        if (customer != null) {
            body.put("customer_id", customer);
        } else {
            body.put("buyer_name", "Typed Buyer 01");
        }
        body.put("sale_date", day.toString());
        if (due != null) {
            body.put("due_date", due.toString());
        }
        body.put("lines", List.of(Map.of("product_id", product, "qty", qty)));
        ResponseEntity<JsonNode> r =
                api.postKeyed("/sales", body, OWNER, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    JsonNode list() {
        ResponseEntity<JsonNode> r = api.get("/credit-collector", OWNER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    JsonNode row(UUID customer) {
        for (JsonNode b : list().get("buyers")) {
            if (b.get("customer_id").asString().equals(customer.toString())) {
                return b;
            }
        }
        throw new AssertionError("no row for " + customer);
    }

    ResponseEntity<JsonNode> consent(UUID customer, String status, String how) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", status);
        if (how != null) {
            body.put("how", how);
        }
        return api.call(HttpMethod.PUT, "/credit-collector/" + customer + "/consent", body, OWNER, "*", Map.of());
    }

    ResponseEntity<JsonNode> remind(UUID customer) {
        return api.post("/credit-collector/" + customer + "/reminders", Map.of("channel", "whatsapp"), OWNER);
    }

    ResponseEntity<JsonNode> promise(UUID customer, LocalDate day, long amount) {
        return api.post(
                "/credit-collector/" + customer + "/promises",
                Map.of("promised_on", day.toString(), "amount_minor", amount),
                OWNER);
    }

    static String reason(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(r.getBody().get("code").asString()).isEqualTo("reminder_blocked");
        return r.getBody().get("reason").asString();
    }

    static List<String> fields(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        List<String> out = new ArrayList<>();
        r.getBody().get("errors").forEach(e -> out.add(e.get("field").asString()));
        return out;
    }

    @Test
    void frRet126_whoOwesMostAndLongestComesFirstAndATypedNameIsNotListed() {
        UUID recent = buyer("Test Buyer Recent", "0700000051");
        UUID old = buyer("Test Buyer Old", "0700000052");
        UUID paidUp = buyer("Test Buyer Paid", "0700000053");
        creditSale(recent, "200", TODAY.minusDays(2), null);
        creditSale(old, "150", TODAY.minusDays(60), TODAY.minusDays(30));
        creditSale(old, "50", TODAY.minusDays(10), null);
        creditSale(null, "500", TODAY.minusDays(90), null);
        UUID settled = creditSale(paidUp, "10", TODAY.minusDays(5), null);
        assertThat(api.postKeyed(
                                "/sales/" + settled + "/payments",
                                Map.of("amount_minor", 10_000, "method", "cash"),
                                OWNER,
                                "*",
                                UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);

        JsonNode body = list();

        assertThat(body.get("as_of").asString()).isEqualTo(TODAY.toString());
        assertThat(body.get("currency").asString()).isEqualTo("UGX");
        assertThat(body.get("remind_gap_days").asInt()).isEqualTo(3);
        // The typed name has no record to remind and the paid-up buyer owes nothing: neither is listed.
        assertThat(body.get("buyer_count").asInt()).isEqualTo(2);
        // Issue #1401: what they owe, and what the typed name owes beside it, are together credit control's total.
        assertThat(body.get("owed_minor").asLong()).isEqualTo(400_000);
        assertThat(body.get("owed_without_record_minor").asLong()).isEqualTo(500_000);
        assertThat(api.get("/reports/credit-control", OWNER)
                        .getBody()
                        .get("totals")
                        .get("owed_minor")
                        .asLong())
                .isEqualTo(900_000);
        List<String> order = new ArrayList<>();
        body.get("buyers").forEach(b -> order.add(b.get("name").asString()));
        assertThat(order).containsExactly("Test Buyer Old", "Test Buyer Recent");
        JsonNode first = body.get("buyers").get(0);
        assertThat(first.get("owed_minor").asLong()).isEqualTo(200_000);
        assertThat(first.get("days_owing").asInt()).isEqualTo(60);
        assertThat(first.get("oldest_overdue_days").asInt()).isEqualTo(30);
        assertThat(first.get("last_purchase_on").asString())
                .isEqualTo(TODAY.minusDays(10).toString());
        assertThat(first.get("contact").asString()).isEqualTo("0700000052");
        assertThat(first.get("consent").asString()).isEqualTo("not_asked");
        assertThat(first.get("remind").asString()).isEqualTo("not_agreed");
        assertThat(first.has("last_reminded_on")).isFalse();
        assertThat(first.has("promise")).isFalse();
        assertThat(body.get("buyers").get(1).has("oldest_overdue_days")).isFalse();
    }

    @Test
    void frRet126_aReminderNeedsAYesForTheBuyersNumberThenGoesOnceInThreeDays() {
        UUID b = buyer("Test Buyer 01", "0700 000 061");
        UUID noPhone = buyer("Test Buyer 02", null);
        creditSale(b, "120", TODAY.minusDays(20), TODAY.minusDays(5));
        creditSale(noPhone, "30", TODAY.minusDays(20), null);

        // No yes yet: no draft, no reminder.
        assertThat(reason(api.get("/credit-collector/" + b + "/draft", OWNER))).isEqualTo("not_agreed");
        assertThat(reason(remind(b))).isEqualTo("not_agreed");
        // A yes says how it was given, and needs a number on the record.
        assertThat(fields(consent(b, "agreed", null))).containsExactly("how");
        assertThat(fields(consent(b, "stopped", "in_person"))).containsExactly("how");
        ResponseEntity<JsonNode> none = consent(noPhone, "agreed", "in_person");
        assertThat(none.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(none.getBody().get("code").asString()).isEqualTo("no_phone");
        assertThat(row(noPhone).get("remind").asString()).isEqualTo("no_phone");

        ResponseEntity<JsonNode> yes = consent(b, "agreed", "in_person");
        assertThat(yes.getStatusCode()).as("%s", yes.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(yes.getBody().get("consent").asString()).isEqualTo("agreed");
        assertThat(yes.getBody().get("how").asString()).isEqualTo("in_person");
        // The number itself is never stored with the yes, only its hash.
        String stored = TestDatabase.owner()
                .sql("SELECT contact_hash FROM retail_reminder_consents WHERE customer_id = ?")
                .param(b)
                .query(String.class)
                .single();
        assertThat(stored).matches("[0-9a-f]{64}").doesNotContain("700000061");

        ResponseEntity<JsonNode> draft = api.get("/credit-collector/" + b + "/draft", OWNER);
        assertThat(draft.getStatusCode()).as("%s", draft.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(draft.getBody().get("owed_minor").asLong()).isEqualTo(120_000);
        assertThat(draft.getBody().get("text").asString())
                .startsWith("Hello Test Buyer 01")
                .contains("Your balance with us is UGX 120,000, from your last purchase on 27 Nov 2026.")
                .contains("It was due on 12 Dec 2026.")
                .endsWith("Reply STOP if you would rather not get these reminders.");

        ResponseEntity<JsonNode> sent = remind(b);
        assertThat(sent.getStatusCode()).as("%s", sent.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(sent.getBody().get("channel").asString()).isEqualTo("whatsapp");
        assertThat(sent.getBody().get("owed_minor").asLong()).isEqualTo(120_000);
        assertThat(sent.getBody().get("next_remind_on").asString())
                .isEqualTo(TODAY.plusDays(3).toString());
        // A second tap, or a second phone, the same day: refused, and nothing more is stored.
        assertThat(reason(remind(b))).isEqualTo("too_soon");
        assertThat(reason(api.get("/credit-collector/" + b + "/draft", OWNER))).isEqualTo("too_soon");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_credit_reminders WHERE customer_id = ?")
                        .param(b)
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        JsonNode after = row(b);
        assertThat(after.get("last_reminded_on").asString()).isEqualTo(TODAY.toString());
        assertThat(after.get("next_remind_on").asString())
                .isEqualTo(TODAY.plusDays(3).toString());
        assertThat(after.get("remind").asString()).isEqualTo("too_soon");

        // A new number on the record needs a new yes.
        TestDatabase.owner()
                .sql("UPDATE retail_customers SET contact = '0700000062' WHERE id = ?")
                .param(b)
                .update();
        assertThat(row(b).get("consent").asString()).isEqualTo("number_changed");
        assertThat(row(b).get("remind").asString()).isEqualTo("number_changed");
        // Stop is kept until the buyer says yes again.
        assertThat(consent(b, "stopped", null).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(row(b).get("consent").asString()).isEqualTo("stopped");
        assertThat(reason(remind(b))).isEqualTo("stopped");
        // Each change is audited, without the number.
        List<String> audits = TestDatabase.owner()
                .sql("SELECT data::text FROM audit_log WHERE entity_id = ? AND action LIKE 'retail.customer.reminder%'"
                        + " ORDER BY created_at")
                .param(b)
                .query(String.class)
                .list();
        assertThat(audits).hasSize(3);
        assertThat(WithoutIds.in(String.join(" ", audits))).doesNotContain("70000006");
    }

    @Test
    void frRet126_aPromiseIsKeptByAPaymentAndIsReplacedOrCancelled() {
        UUID b = buyer("Test Buyer 03", "0700000071");
        UUID sale = creditSale(b, "80", TODAY.minusDays(15), null);

        assertThat(fields(promise(b, TODAY.minusDays(1), 10_000))).containsExactly("promised_on");
        assertThat(fields(promise(b, TODAY.plusDays(61), 10_000))).containsExactly("promised_on");
        assertThat(fields(promise(b, TODAY.plusDays(1), 80_001))).containsExactly("amount_minor");

        ResponseEntity<JsonNode> first = promise(b, TODAY.plusDays(1), 50_000);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(first.getBody().get("state").asString()).isEqualTo("waiting");
        assertThat(first.getBody().get("paid_minor").asLong()).isZero();
        UUID firstId = UUID.fromString(first.getBody().get("id").asString());

        // A payment toward it a minute after it was recorded keeps it.
        time.set(NOW.plusSeconds(60));
        assertThat(api.postKeyed(
                                "/sales/" + sale + "/payments",
                                Map.of("amount_minor", 50_000, "method", "cash"),
                                OWNER,
                                "*",
                                UUID.randomUUID().toString())
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        JsonNode kept = row(b).get("promise");
        assertThat(kept.get("state").asString()).isEqualTo("kept");
        assertThat(kept.get("paid_minor").asLong()).isEqualTo(50_000);

        // A new promise replaces the live one; the old one is closed, never deleted. The payment came before it.
        time.set(NOW.plusSeconds(120));
        ResponseEntity<JsonNode> second = promise(b, TODAY, 30_000);
        assertThat(second.getStatusCode()).as("%s", second.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(second.getBody().get("state").asString()).isEqualTo("due_today");
        assertThat(list().get("promises_due_today").asInt()).isEqualTo(1);
        assertThat(TestDatabase.owner()
                        .sql("SELECT status FROM retail_credit_promises WHERE id = ?")
                        .param(firstId)
                        .query(String.class)
                        .single())
                .isEqualTo("replaced");
        UUID secondId = UUID.fromString(second.getBody().get("id").asString());
        assertThat(api.post("/credit-collector/" + b + "/promises/" + secondId + "/cancel", Map.of(), OWNER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        ResponseEntity<JsonNode> again =
                api.post("/credit-collector/" + b + "/promises/" + secondId + "/cancel", Map.of(), OWNER);
        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(again.getBody().get("code").asString()).isEqualTo("promise_closed");
        assertThat(api.post("/credit-collector/" + b + "/promises/" + UUID.randomUUID() + "/cancel", Map.of(), OWNER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(row(b).has("promise")).isFalse();
    }

    @Test
    void frRet126_aCashPurchaseOnThePromisedDayPaysNothingTowardThePromise() {
        UUID b = buyer("Test Buyer 06", "0700000101");
        creditSale(b, "80", TODAY.minusDays(15), null);
        ResponseEntity<JsonNode> made = promise(b, TODAY, 50_000);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);

        // The buyer comes in and buys UGX 50,000 of goods for cash, paying nothing toward the debt.
        Map<String, Object> cash = new LinkedHashMap<>();
        cash.put("branch_id", hq);
        cash.put("payment_method", "cash");
        cash.put("customer_id", b);
        cash.put("lines", List.of(Map.of("product_id", product, "qty", "50")));
        ResponseEntity<JsonNode> sold =
                api.postKeyed("/sales", cash, OWNER, "*", UUID.randomUUID().toString());
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode p = row(b).get("promise");
        assertThat(p.get("state").asString()).isEqualTo("due_today");
        assertThat(p.get("paid_minor").asLong()).isZero();
        assertThat(list().get("promises_due_today").asInt()).isEqualTo(1);
    }

    ResponseEntity<JsonNode> pay(UUID sale, long amount, LocalDate paidOn) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("amount_minor", amount);
        body.put("method", "cash");
        if (paidOn != null) {
            body.put("paid_on", paidOn.toString());
        }
        return api.postKeyed(
                "/sales/" + sale + "/payments",
                body,
                OWNER,
                "*",
                UUID.randomUUID().toString());
    }

    @Test
    void frRet126_aDownPaymentOnANewCreditSaleDoesNotKeepThePromise() {
        UUID b = buyer("Test Buyer 07", "0700000111");
        creditSale(b, "80", TODAY.minusDays(15), null);
        assertThat(promise(b, TODAY.plusDays(3), 50_000).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // The next day the buyer takes UGX 100,000 more on credit and pays UGX 50,000 of it at the till.
        time.set(NOW.plusSeconds(86_400));
        UUID fresh = creditSale(b, "100", TODAY.plusDays(1), null);
        ResponseEntity<JsonNode> paid = pay(fresh, 50_000, null);
        assertThat(paid.getStatusCode()).as("%s", paid.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode p = row(b).get("promise");
        assertThat(p.get("state").asString()).isEqualTo("waiting");
        assertThat(p.get("paid_minor").asLong()).isZero();
    }

    @Test
    void frRet126_aPaymentDatedBeforeThePromiseDoesNotKeepIt() {
        UUID b = buyer("Test Buyer 08", "0700000121");
        UUID sale = creditSale(b, "80", TODAY.minusDays(15), null);
        assertThat(promise(b, TODAY.plusDays(2), 30_000).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // Recorded after the promise, but dated the day before it was made: money the buyer paid earlier.
        time.set(NOW.plusSeconds(60));
        ResponseEntity<JsonNode> late = pay(sale, 30_000, TODAY.minusDays(1));
        assertThat(late.getStatusCode()).as("%s", late.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode p = row(b).get("promise");
        assertThat(p.get("state").asString()).isEqualTo("waiting");
        assertThat(p.get("paid_minor").asLong()).isZero();
    }

    /** Edit a sale (issue #1010): the quantity of its one line put right; answers the corrected sale. */
    ResponseEntity<JsonNode> edit(UUID sale, String qty) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("reason", "Wrong quantity typed");
        body.put("lines", List.of(Map.of("line_no", 1, "qty", qty)));
        return api.postKeyed(
                "/sales/" + sale + "/edit", body, OWNER, "*", UUID.randomUUID().toString());
    }

    @Test
    void frRet126_aSaleEditedAfterThePromiseOnTheSameDayStillCountsTowardIt() {
        UUID b = buyer("Test Buyer 09", "0700000131");
        // 10:00 a credit sale of UGX 80,000, 11:00 a promise of 50,000, 12:00 the sale is edited to 70,000, 13:00 a
        // payment.
        UUID sale = creditSale(b, "80", TODAY, null);
        time.set(NOW.plusSeconds(3_600));
        assertThat(promise(b, TODAY.plusDays(2), 50_000).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        time.set(NOW.plusSeconds(7_200));
        ResponseEntity<JsonNode> edited = edit(sale, "70");
        assertThat(edited.getStatusCode().is2xxSuccessful())
                .as("%s", edited.getBody())
                .isTrue();
        UUID replacement = UUID.fromString(edited.getBody().get("id").asString());
        assertThat(replacement).isNotEqualTo(sale);
        time.set(NOW.plusSeconds(10_800));
        ResponseEntity<JsonNode> paid = pay(replacement, 50_000, null);
        assertThat(paid.getStatusCode()).as("%s", paid.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode p = row(b).get("promise");
        assertThat(p.get("state").asString()).isEqualTo("kept");
        assertThat(p.get("paid_minor").asLong()).isEqualTo(50_000);
    }

    @Test
    void frRet126_aPaymentMadeBeforeThePromiseOnTheSameDayDoesNotCountAndThePaidSaleCannotBeEdited() {
        UUID b = buyer("Test Buyer 10", "0700000141");
        // 10:00 a credit sale and a payment of 30,000 on it, 11:00 a promise of 30,000, 12:00 an edit is tried.
        UUID sale = creditSale(b, "80", TODAY, null);
        assertThat(pay(sale, 30_000, null).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        time.set(NOW.plusSeconds(3_600));
        assertThat(promise(b, TODAY.plusDays(2), 30_000).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        time.set(NOW.plusSeconds(7_200));
        // A credit sale with a payment is never edited, so no payment is ever carried into a replacement sale.
        ResponseEntity<JsonNode> edited = edit(sale, "70");
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(edited.getBody().get("code").asString()).isEqualTo("sale_has_payments");

        JsonNode p = row(b).get("promise");
        assertThat(p.get("state").asString()).isEqualTo("waiting");
        assertThat(p.get("paid_minor").asLong()).isZero();
    }

    @Test
    void frRet126_aDownPaymentOnANewCreditSaleTheSameDayAsThePromiseDoesNotKeepIt() {
        UUID b = buyer("Test Buyer 11", "0700000151");
        creditSale(b, "80", TODAY.minusDays(15), null);
        assertThat(promise(b, TODAY.plusDays(3), 50_000).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // An hour later, the same day: UGX 100,000 more on credit and 50,000 of it paid at the till.
        time.set(NOW.plusSeconds(3_600));
        UUID fresh = creditSale(b, "100", TODAY, null);
        assertThat(pay(fresh, 50_000, null).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode p = row(b).get("promise");
        assertThat(p.get("state").asString()).isEqualTo("waiting");
        assertThat(p.get("paid_minor").asLong()).isZero();
    }

    @Test
    void frRet126_aPromiseWhoseDayPassedUnpaidIsBrokenAndTheReminderAsksForANewDay() {
        UUID b = buyer("Test Buyer 04", "0700000081");
        creditSale(b, "40", TODAY.minusDays(30), null);
        // Recorded a week ago for three days ago, nothing paid since.
        TestDatabase.owner()
                .sql("INSERT INTO retail_credit_promises (id, tenant_id, customer_id, made_on, promised_on,"
                        + " amount_minor, currency, created_by, created_at)"
                        + " VALUES (?, ?, ?, ?, ?, 40000, 'UGX', ?, ?)")
                .params(
                        UUID.randomUUID(),
                        t.tenantId(),
                        b,
                        java.sql.Date.valueOf(TODAY.minusDays(7)),
                        java.sql.Date.valueOf(TODAY.minusDays(3)),
                        api.userId(),
                        java.sql.Timestamp.from(NOW.minusSeconds(7 * 86_400)))
                .update();
        JsonNode body = list();
        assertThat(body.get("promises_broken").asInt()).isEqualTo(1);
        assertThat(row(b).get("promise").get("state").asString()).isEqualTo("broken");

        assertThat(consent(b, "agreed", "on_the_phone").getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(api.get("/credit-collector/" + b + "/draft", OWNER)
                        .getBody()
                        .get("text")
                        .asString())
                .contains("You planned to pay UGX 40,000 on Mon 14 Dec 2026. Please tell us a new day that suits you.");
    }

    @Test
    void frRet126_theOwnersPermissionOnlyAndOneBusinessOnly() {
        UUID b = buyer("Test Buyer 05", "0700000091");
        creditSale(b, "10", TODAY.minusDays(3), null);
        // Without retail.credit.manage: refused, whatever the route.
        for (String path : List.of("/credit-collector", "/credit-collector/" + b + "/draft")) {
            assertThat(api.get(path, ADMIN).getStatusCode()).as(path).isEqualTo(HttpStatus.FORBIDDEN);
        }
        assertThat(api.post("/credit-collector/" + b + "/reminders", Map.of("channel", "sms"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);

        // Another business sees none of it, and its owner cannot reach this buyer by id.
        TestDatabase.Fixture other = TestDatabase.tenant("collector-other", false, true);
        RetailTestSupport theirs = new RetailTestSupport(http, other);
        JsonNode theirList = theirs.get("/credit-collector", OWNER).getBody();
        assertThat(theirList.get("buyer_count").asInt()).isZero();
        assertThat(theirList.get("buyers")).isEmpty();
        assertThat(theirs.get("/credit-collector/" + b + "/draft", OWNER).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(theirs.call(
                                HttpMethod.PUT,
                                "/credit-collector/" + b + "/consent",
                                Map.of("status", "stopped"),
                                OWNER,
                                "*",
                                Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(theirs.post(
                                "/credit-collector/" + b + "/promises",
                                Map.of("promised_on", TODAY.toString(), "amount_minor", 1_000),
                                OWNER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_reminder_consents WHERE customer_id = ?")
                        .param(b)
                        .query(Long.class)
                        .single())
                .isZero();
    }
}
