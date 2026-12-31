package com.rincoltech.bms.lending.requests.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.lending.loans.LoanFixtures;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1823, ADR-256, FR-ORG-10 to FR-ORG-13: the public link of a lender, and what staff do with what comes from it. Fabricated people and
 * numbers only. Every public call comes from its own documentation address (RFC 5737, RFC 2544) unless the test is about the address.
 */
class LoanRequestIT extends LoanFixtures {

    static final String PUBLIC = "/api/v1/lending/public/loan-requests";
    static final String STAFF = "/api/v1/lending/loan-requests";
    private static final AtomicInteger ADDRESS = new AtomicInteger(1);

    @Autowired
    JdbcClient app;

    @BeforeEach
    void openTheLink() {
        assertThat(switchLink(true).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    // ---- Helpers -----------------------------------------------------------------------------------

    ResponseEntity<JsonNode> switchLink(boolean open) {
        return send(HttpMethod.PUT, STAFF + "/settings", as(officer, adminPerms, "*", null), Map.of("open", open));
    }

    static String freshAddress() {
        int n = ADDRESS.getAndIncrement();
        return "198.18." + (n / 250) + "." + (n % 250 + 1);
    }

    static Map<String, Object> form(String name, String phone, long amount) {
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("request_key", UUID.randomUUID().toString());
        f.put("full_name", name);
        f.put("phone", phone);
        f.put("amount_minor", amount);
        f.put("purpose_category", "business");
        f.put("term_count", 3);
        f.put("term_unit", "month");
        return f;
    }

    ResponseEntity<JsonNode> ask(Map<String, Object> form) {
        return ask(form, freshAddress());
    }

    ResponseEntity<JsonNode> ask(Map<String, Object> form, String from) {
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        h.add("X-Forwarded-For", from);
        return send(HttpMethod.POST, PUBLIC, h, form);
    }

    ResponseEntity<JsonNode> page() {
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        return send(HttpMethod.GET, PUBLIC, h, null);
    }

    JsonNode list(String status) {
        ResponseEntity<JsonNode> r = asOfficer(HttpMethod.GET, STAFF + "?status=" + status, null, null);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody().get("items");
    }

    JsonNode detail(String id) {
        ResponseEntity<JsonNode> r = asOfficer(HttpMethod.GET, STAFF + "/" + id, null, null);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    String only(String status) {
        JsonNode items = list(status);
        assertThat(items.size()).isEqualTo(1);
        return items.get(0).get("id").asString();
    }

    ResponseEntity<JsonNode> refuse(String id, boolean block) {
        return asOfficer(HttpMethod.POST, STAFF + "/" + id + "/refuse", null, Map.of("block_phone", block));
    }

    long count(String table) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM " + table + " WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    static void sameAnswer(ResponseEntity<JsonNode> one, ResponseEntity<JsonNode> other) {
        assertThat(one.getStatusCode()).isEqualTo(HttpStatus.ACCEPTED);
        assertThat(other.getStatusCode()).isEqualTo(one.getStatusCode());
        assertThat(other.getBody()).isEqualTo(one.getBody());
        assertThat(other.getHeaders().headerNames())
                .containsExactlyInAnyOrderElementsOf(one.getHeaders().headerNames());
    }

    // ---- The link ----------------------------------------------------------------------------------

    @Test
    void theLinkIsOffUntilTheOwnerSwitchesItOn() {
        t = TestDatabase.tenant("reqoff", true);
        assertThat(page().getBody().get("open").asBoolean()).isFalse();
        ResponseEntity<JsonNode> refused = ask(form("Test Borrower 01", "0700000001", 100_000));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("not_open");
        assertThat(count("lending_loan_requests")).isZero();

        ResponseEntity<JsonNode> byOfficer = asOfficer(HttpMethod.PUT, STAFF + "/settings", null, Map.of("open", true));
        assertThat(byOfficer.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        JsonNode on = switchLink(true).getBody();
        assertThat(on.get("open").asBoolean()).isTrue();
        assertThat(on.get("link").asString()).contains(t.slug()).endsWith("/ask-for-a-loan");
        assertThat(page().getBody().get("open").asBoolean()).isTrue();
        assertThat(ask(form("Test Borrower 01", "0700000001", 100_000)).getStatusCode())
                .isEqualTo(HttpStatus.ACCEPTED);
        assertThat(switchLink(false).getBody().get("waiting").asInt()).isEqualTo(1);
        assertThat(page().getBody().get("open").asBoolean()).isFalse();
    }

    @Test
    void aSuspendedBusinessAndOneWithoutLendingTakeNoRequests() {
        TestDatabase.owner()
                .sql("UPDATE tenants SET status = 'suspended' WHERE id = ?")
                .param(t.tenantId())
                .update();
        assertThat(page().getBody().get("open").asBoolean()).isFalse();
        assertThat(ask(form("Test Borrower 01", "0700000001", 100_000))
                        .getStatusCode()
                        .is2xxSuccessful())
                .isFalse();

        t = TestDatabase.tenant("reqshop", false, true);
        assertThat(page().getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(ask(form("Test Borrower 01", "0700000001", 100_000)).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    // ---- What a request is, and is not -------------------------------------------------------------

    @Test
    void aRequestIsListedForStaffAndCreatesNothingElse() {
        assertThat(ask(form("Test Borrower 01", "0700 000 001", 250_000)).getStatusCode())
                .isEqualTo(HttpStatus.ACCEPTED);
        JsonNode item = list("new").get(0);
        assertThat(item.get("full_name").asString()).isEqualTo("Test Borrower 01");
        assertThat(item.get("amount_minor").asLong()).isEqualTo(250_000);
        assertThat(item.get("currency").asString()).isEqualTo("UGX");
        assertThat(item.has("phone")).as("the list holds no number").isFalse();
        JsonNode one = detail(item.get("id").asString());
        assertThat(one.get("phone").asString()).isEqualTo("+256700000001");
        assertThat(one.get("members").size()).isZero();
        assertThat(one.get("member_elsewhere").asBoolean()).isFalse();
        for (String table : List.of("lending_members", "lending_loans", "journal_entries", "approval_requests")) {
            assertThat(count(table)).as(table).isZero();
        }
        String audit = TestDatabase.owner()
                .sql("SELECT string_agg(a::text, ' ') FROM audit_log a WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(String.class)
                .single();
        assertThat(audit).contains("lending.loan_request.received").doesNotContain("Test Borrower 01", "700000001");
    }

    @Test
    void aFormThatIsNotFilledInIsRefusedFieldByField() {
        Map<String, Object> bad = form("Test Borrower 01", "12345", 250_000);
        assertThat(ask(bad).getBody().toString()).contains("invalid_phone");
        bad = form("Test Borrower 01", "0700000001", 0);
        assertThat(ask(bad).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        bad = form("x".repeat(121), "0700000001", 1000);
        assertThat(ask(bad).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        bad = form("Test Borrower 01", "0700000001", 1000);
        bad.put("purpose_category", "other");
        assertThat(ask(bad).getBody().toString()).contains("purpose_text");
        assertThat(count("lending_loan_requests")).isZero();
    }

    // ---- The page tells nothing ----------------------------------------------------------------------

    @Test
    void theAnswerIsTheSameForAMemberAStrangerASecondRequestAndABlockedNumber() {
        member("Test Member 01", "0700000011", t.headOffice(), true);
        ResponseEntity<JsonNode> stranger = ask(form("Test Borrower 02", "0700000012", 100_000));
        ResponseEntity<JsonNode> member = ask(form("Test Member 01", "0700000011", 100_000));
        sameAnswer(stranger, member);
        sameAnswer(stranger, ask(form("Test Borrower 02", "0700000012", 120_000)));
        for (JsonNode item : list("new")) {
            assertThat(refuse(item.get("id").asString(), true).getStatusCode()).isEqualTo(HttpStatus.OK);
        }
        sameAnswer(stranger, ask(form("Test Borrower 02", "0700000012", 100_000)));
        assertThat(list("new").size()).as("a blocked number leaves nothing").isZero();
        assertThat(count("lending_loan_requests")).isEqualTo(2);
    }

    @Test
    void theAnswerTakesTheSameLeastTimeWhateverIsDone() {
        ask(form("Test Borrower 02", "0700000012", 100_000));
        refuse(only("new"), true);
        for (String phone : List.of("0700000012", "0700000013")) {
            long started = System.nanoTime();
            ask(form("Test Borrower 02", phone, 100_000));
            assertThat((System.nanoTime() - started) / 1_000_000).isGreaterThanOrEqualTo(400);
        }
    }

    // ---- Once, however often it is sent ----------------------------------------------------------------

    @Test
    void theSameRequestSentTwiceIsOneRequestAlsoAfterItWasAnswered() {
        Map<String, Object> form = form("Test Borrower 01", "0700000001", 100_000);
        ask(form);
        ask(form);
        assertThat(list("new").get(0).get("times_sent").asInt()).isEqualTo(1);
        refuse(only("new"), false);
        ask(form);
        assertThat(list("new").size()).isZero();
        assertThat(count("lending_loan_requests")).isEqualTo(1);
    }

    @Test
    void aSecondRequestFromANumberReplacesTheDetailsOfTheOpenOne() {
        ask(form("Test Borrower 01", "0700000001", 100_000));
        String id = only("new");
        ask(form("Test Borrower 01", "+256700000001", 300_000));
        assertThat(only("new")).isEqualTo(id);
        JsonNode one = detail(id);
        assertThat(one.get("amount_minor").asLong()).isEqualTo(300_000);
        assertThat(one.get("times_sent").asInt()).isEqualTo(2);
        refuse(id, false);
        ask(form("Test Borrower 01", "0700000001", 50_000));
        assertThat(only("new")).as("after an answer the number may ask again").isNotEqualTo(id);
    }

    @Test
    void requestsOfOneNumberAtTheSameMomentAreOneRequest() throws Exception {
        try (ExecutorService pool = Executors.newFixedThreadPool(4)) {
            List<Callable<ResponseEntity<JsonNode>>> calls = new ArrayList<>();
            for (int i = 0; i < 4; i++) {
                calls.add(() -> ask(form("Test Borrower 01", "0700000001", 100_000)));
            }
            for (Future<ResponseEntity<JsonNode>> f : pool.invokeAll(calls)) {
                assertThat(f.get().getStatusCode()).isEqualTo(HttpStatus.ACCEPTED);
            }
        }
        assertThat(count("lending_loan_requests")).isEqualTo(1);
    }

    // ---- Misuse ------------------------------------------------------------------------------------------

    @Test
    void oneAddressIsStoppedAfterItsLimit() {
        String from = freshAddress();
        Map<String, Object> bad = form("Test Borrower 01", "12345", 100_000);
        for (int i = 0; i < PublicLoanRequestController.PER_ADDRESS.capacity(); i++) {
            assertThat(ask(bad, from).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        }
        ResponseEntity<JsonNode> stopped = ask(form("Test Borrower 01", "0700000001", 100_000), from);
        assertThat(stopped.getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(stopped.getBody().get("code").asString()).isEqualTo("rate_limited");
    }

    @Test
    void oneNumberIsDroppedWithoutAWordAfterItsLimit() {
        int limit = PublicLoanRequestService.PER_PHONE.capacity();
        ResponseEntity<JsonNode> first = ask(form("Test Borrower 01", "0700000001", 1_000));
        for (int i = 2; i <= limit + 1; i++) {
            sameAnswer(first, ask(form("Test Borrower 01", "0700000001", i * 1_000L)));
        }
        assertThat(detail(only("new")).get("amount_minor").asLong()).isEqualTo(limit * 1_000L);
    }

    @Test
    void aBusinessTakesALimitedNumberOfNewRequestsADay() {
        TestDatabase.owner()
                .sql("""
                        INSERT INTO lending_loan_requests (id, tenant_id, full_name, phone_e164, amount_minor, currency,
                            purpose_category, term_count, term_unit, last_key, first_sent_at, last_sent_at)
                        SELECT gen_random_uuid(), ?, 'Test Borrower ' || n, '+2567000' || lpad(n::text, 5, '0'), 1000, 'UGX', 'business', 1,
                               'month', gen_random_uuid(), now(), now()
                          FROM generate_series(1, ?) n
                        """)
                .params(t.tenantId(), PublicLoanRequestService.PER_DAY)
                .update();
        for (String phone : List.of("0700000001", "0709999999")) {
            ResponseEntity<JsonNode> full = ask(form("Test Borrower 01", phone, 100_000));
            assertThat(full.getStatusCode())
                    .as("an open request and a new number get the same answer")
                    .isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
            assertThat(full.getBody().get("code").asString()).isEqualTo("too_many_today");
        }
    }

    @Test
    void aBlockedNumberCanBeLetInAgain() {
        ask(form("Test Borrower 01", "0700000001", 100_000));
        JsonNode refused = refuse(only("new"), true).getBody();
        assertThat(refused.get("blocked").asBoolean()).isTrue();
        ask(form("Test Borrower 01", "0700000001", 100_000));
        assertThat(list("new").size()).isZero();
        JsonNode blocks = asOfficer(HttpMethod.GET, STAFF + "/blocked", null, null)
                .getBody()
                .get("items");
        assertThat(blocks.size()).isEqualTo(1);
        String block = STAFF + "/blocked/" + blocks.get(0).get("id").asString();
        assertThat(asOfficer(HttpMethod.DELETE, block, null, null).getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(asOfficer(HttpMethod.DELETE, block, null, null).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        ask(form("Test Borrower 01", "0700000001", 100_000));
        assertThat(list("new").size()).isEqualTo(1);
    }

    // ---- Staff -------------------------------------------------------------------------------------------

    @Test
    void staffSeeWhetherTheNumberIsAMembersWithinTheirBranches() {
        String member = member("Test Member 01", "0700000011", t.headOffice(), true);
        ask(form("Somebody Else", "0700000011", 100_000));
        String id = only("new");
        JsonNode one = detail(id);
        assertThat(one.get("members").get(0).get("member_id").asString()).isEqualTo(member);
        assertThat(one.get("members").get(0).get("full_name").asString()).isEqualTo("Test Member 01");
        JsonNode elsewhere = send(
                        HttpMethod.GET,
                        STAFF + "/" + id,
                        as(officer, officerPerms, t.secondBranch().toString(), null),
                        null)
                .getBody();
        assertThat(elsewhere.get("members").size()).isZero();
        assertThat(elsewhere.get("member_elsewhere").asBoolean()).isTrue();
        assertThat(elsewhere.toString()).doesNotContain("Test Member 01");
    }

    @Test
    void theApplicationMarksTheRequestTakenOnce() {
        String member = member("Test Member 01", "0700000011", t.headOffice(), true);
        String product = product("REQ1", false, false);
        ask(form("Test Member 01", "0700000011", 200_000));
        String id = only("new");

        ResponseEntity<JsonNode> loan = applyFrom(id, member, product);
        assertThat(loan.getStatusCode()).as("%s", loan.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(loan.getBody().get("status").asString())
                .as("the application is as any other")
                .isEqualTo("draft");
        JsonNode one = detail(id);
        assertThat(one.get("status").asString()).isEqualTo("taken");
        assertThat(one.get("loan_id").asString())
                .isEqualTo(loan.getBody().get("id").asString());
        assertThat(one.get("loan_no").asString())
                .isEqualTo(loan.getBody().get("loan_no").asString());

        ResponseEntity<JsonNode> again = applyFrom(id, member, product);
        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(again.getBody().get("code").asString()).isEqualTo("loan_request_answered");
        assertThat(count("lending_loans")).as("the refused one left no loan").isEqualTo(1);
        assertThat(refuse(id, false).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(applyFrom(UUID.randomUUID().toString(), member, product).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    ResponseEntity<JsonNode> applyFrom(String request, String member, String product) {
        return asOfficer(
                HttpMethod.POST,
                LOANS,
                null,
                Map.of(
                        "member_id",
                        member,
                        "product_id",
                        product,
                        "requested_principal_minor",
                        200_000,
                        "requested_term_count",
                        2,
                        "purpose_category",
                        "business",
                        "loan_request_id",
                        request));
    }

    @Test
    void theListIsPagedNewestFirst() {
        for (int i = 1; i <= 3; i++) {
            ask(form("Test Borrower 0" + i, "070000000" + i, 100_000));
        }
        JsonNode first =
                asOfficer(HttpMethod.GET, STAFF + "?limit=2", null, null).getBody();
        assertThat(first.get("items").get(0).get("full_name").asString()).isEqualTo("Test Borrower 03");
        JsonNode rest = asOfficer(
                        HttpMethod.GET,
                        STAFF + "?limit=2&cursor=" + first.get("next_cursor").asString(),
                        null,
                        null)
                .getBody();
        assertThat(rest.get("items").size()).isEqualTo(1);
        assertThat(rest.get("items").get(0).get("full_name").asString()).isEqualTo("Test Borrower 01");
        assertThat(asOfficer(HttpMethod.GET, STAFF + "?status=other", null, null)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void someoneWhoMayNotTakeApplicationsAndAnotherBusinessSeeNothing() {
        ask(form("Test Borrower 01", "0700000001", 100_000));
        String id = only("new");
        HttpHeaders reader = as(officer, "lending.loans.read,lending.members.read", "*", null);
        for (String path : List.of("", "/summary", "/blocked", "/" + id)) {
            assertThat(send(HttpMethod.GET, STAFF + path, reader, null).getStatusCode())
                    .as(path)
                    .isEqualTo(HttpStatus.FORBIDDEN);
        }
        t = TestDatabase.tenant("reqother", true);
        assertThat(list("new").size()).isZero();
        assertThat(asOfficer(HttpMethod.GET, STAFF + "/" + id, null, null).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(refuse(id, false).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    // ---- Kept for 90 days ----------------------------------------------------------------------------------

    @Test
    void oldRequestsAreDeletedAlsoForASuspendedBusiness() {
        for (int i = 1; i <= 4; i++) {
            ask(form("Test Borrower 0" + i, "070000000" + i, 100_000));
        }
        for (JsonNode item : list("new")) {
            String name = item.get("full_name").asString();
            if (name.endsWith("1") || name.endsWith("2")) {
                refuse(item.get("id").asString(), false);
            }
        }
        age("Test Borrower 01", 91);
        age("Test Borrower 02", 89);
        age("Test Borrower 03", 91);
        TestDatabase.owner()
                .sql("UPDATE tenants SET status = 'suspended' WHERE id = ?")
                .param(t.tenantId())
                .update();
        app.sql("SELECT lending_loan_requests_housekeeping()")
                .query(Integer.class)
                .single();
        assertThat(TestDatabase.owner()
                        .sql("SELECT full_name FROM lending_loan_requests WHERE tenant_id = ? ORDER BY full_name")
                        .param(t.tenantId())
                        .query(String.class)
                        .list())
                .containsExactly("Test Borrower 02", "Test Borrower 04");
    }

    void age(String name, int days) {
        TestDatabase.owner().sql("""
                        UPDATE lending_loan_requests
                           SET first_sent_at = now() - interval '200 days', last_sent_at = now() - make_interval(days => ?),
                               decided_at = CASE WHEN decided_at IS NULL THEN NULL ELSE now() - make_interval(days => ?) END
                         WHERE tenant_id = ? AND full_name = ?
                        """).params(days, days, t.tenantId(), name).update();
    }
}
