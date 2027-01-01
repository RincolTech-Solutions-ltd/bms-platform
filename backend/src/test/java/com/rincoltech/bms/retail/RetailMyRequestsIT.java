package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import com.rincoltech.bms.testsupport.HeldLocks;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1850: somebody who sends things for approval and may not read the approvals sees their own requests that wait, may cancel
 * them, and nothing else of the approvals. Fabricated data.
 */
class RetailMyRequestsIT extends IntegrationTest {

    /** Somebody at the till who may record an expense and ask for a sale to be deleted, and may not read the approvals. */
    static final String SELLER = CashbookTestSupport.CASHIER + ",retail.sale.void";

    static final String CHECKER = "core.settings.manage,core.approvals.read";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport seller;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;
    UUID[] fare;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("my-requests", false, true);
        seller = new RetailTestSupport(http, t);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = seller.product("MR-1", 1_000, 1_500);
        seller.stockUp(hq, product, "20");
        fare = cb.categoryWithItem("Transport", "Boda fare", false);
        rule("retail_expense", true);
        rule("retail_sale_void", true);
    }

    // ---- helpers ---------------------------------------------------------------------------

    void rule(String action, boolean on) {
        TestDatabase.owner()
                .sql("INSERT INTO tenant_settings (id, tenant_id) VALUES (?, ?) ON CONFLICT (tenant_id) DO NOTHING")
                .params(UUID.randomUUID(), t.tenantId())
                .update();
        TestDatabase.owner().sql("""
                        UPDATE tenant_settings SET settings = settings || jsonb_build_object('approval_switches',
                               coalesce(settings->'approval_switches', '{}'::jsonb) || jsonb_build_object(?::text, ?))
                         WHERE tenant_id = ?
                        """).params(action, on, t.tenantId()).update();
    }

    ResponseEntity<JsonNode> call(
            HttpMethod method, String path, RetailTestSupport who, String permissions, String branches) {
        return http.exchange(
                "/api/v1" + path,
                method,
                new HttpEntity<>(
                        method == HttpMethod.POST ? Map.of("note", "Checked") : null,
                        who.headers(permissions, branches, Map.of())),
                JsonNode.class);
    }

    String expense(RetailTestSupport who, UUID branch, long amount) {
        ResponseEntity<JsonNode> r = who.postKeyed(
                "/expenses",
                Map.of("branch_id", branch, "category_id", fare[0], "item_id", fare[1], "amount_minor", amount),
                SELLER,
                "*",
                CashbookTestSupport.key());
        assertThat(r.getStatusCode().value()).as("%s", r.getBody()).isEqualTo(202);
        return r.getBody().get("approval_id").asString();
    }

    UUID sale() {
        return RetailTestSupport.id(seller.sell(hq, "cash", product, "1"));
    }

    String voidOf(UUID sale) {
        ResponseEntity<JsonNode> r = seller.post("/sales/" + sale + "/void", Map.of("reason", "Rang up twice"), SELLER);
        assertThat(r.getStatusCode().value()).as("%s", r.getBody()).isEqualTo(202);
        return r.getBody().get("approval_id").asString();
    }

    List<String> mine(RetailTestSupport who, String branches) {
        ResponseEntity<JsonNode> r = call(HttpMethod.GET, "/approvals/mine", who, SELLER, branches);
        assertThat(r.getStatusCode().value()).as("%s", r.getBody()).isEqualTo(200);
        List<String> ids = new ArrayList<>();
        r.getBody().get("items").forEach(i -> ids.add(i.get("id").asString()));
        return ids;
    }

    ResponseEntity<JsonNode> cancel(String id, RetailTestSupport who, String permissions, String branches) {
        return call(HttpMethod.POST, "/approvals/" + id + "/cancel", who, permissions, branches);
    }

    String status(String id) {
        return TestDatabase.owner()
                .sql("SELECT status FROM approval_requests WHERE id = ?::uuid")
                .param(id)
                .query(String.class)
                .single();
    }

    // ---- the list ----------------------------------------------------------------------------

    @Test
    void whoeverAskedSeesTheirOwnRequestsThatWaitNewestFirstAndNobodyElses() {
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        String first = expense(seller, hq, 5_000);
        String second = voidOf(sale());
        String theirs = expense(colleague, hq, 7_000);

        assertThat(mine(seller, "*")).containsExactly(second, first);
        assertThat(mine(colleague, "*")).containsExactly(theirs);

        JsonNode row = call(HttpMethod.GET, "/approvals/mine", seller, SELLER, "*")
                .getBody()
                .get("items")
                .get(1);
        assertThat(row.get("action_type").asString()).isEqualTo("retail_expense");
        assertThat(row.get("amount_minor").asLong()).isEqualTo(5_000);
        assertThat(row.get("status").asString()).isEqualTo("pending");
        assertThat(row.get("can_cancel").asBoolean()).isTrue();
        assertThat(row.get("can_decide").asBoolean()).isFalse();
        assertThat(row.path("payload").isMissingNode() || row.get("payload").isNull())
                .as("no payload in the list")
                .isTrue();
    }

    @Test
    void oneThatNoLongerWaitsIsNotListed() {
        String cancelled = expense(seller, hq, 5_000);
        String expired = expense(seller, hq, 6_000);
        String waits = expense(seller, hq, 7_000);
        assertThat(cancel(cancelled, seller, SELLER, "*").getStatusCode().value())
                .isEqualTo(200);
        // Past its time and not yet closed by the nightly run.
        TestDatabase.owner()
                .sql("UPDATE approval_requests SET requested_at = now() - interval '9 days',"
                        + " expires_at = now() - interval '2 days' WHERE id = ?::uuid")
                .param(expired)
                .update();
        assertThat(mine(seller, "*")).containsExactly(waits);
    }

    @Test
    void aBranchThePersonNoLongerWorksAtIsNotListedAndItsRequestNotCancelled() {
        String here = expense(seller, hq, 5_000);
        String there = expense(seller, t.secondBranch(), 6_000);
        assertThat(mine(seller, hq.toString())).containsExactly(here);
        assertThat(cancel(there, seller, SELLER, hq.toString()).getStatusCode().value())
                .isEqualTo(404);
        assertThat(status(there)).isEqualTo("pending");
    }

    @Test
    void anotherBusinessSeesAndCancelsNothing() {
        String id = expense(seller, hq, 5_000);
        TestDatabase.Fixture other = TestDatabase.tenant("my-requests-b", false, true);
        HttpHeaders h = new RetailTestSupport(http, other).headers(SELLER, "*", Map.of());
        // The same person's id in the other business: only the business keeps them apart.
        h.set("X-Dev-User-Id", seller.userId().toString());
        ResponseEntity<JsonNode> list =
                http.exchange("/api/v1/approvals/mine", HttpMethod.GET, new HttpEntity<>(h), JsonNode.class);
        assertThat(list.getStatusCode().value()).isEqualTo(200);
        assertThat(list.getBody().get("items").size()).isZero();
        assertThat(http.exchange(
                                "/api/v1/approvals/" + id + "/cancel",
                                HttpMethod.POST,
                                new HttpEntity<>(h),
                                JsonNode.class)
                        .getStatusCode()
                        .value())
                .isEqualTo(404);
        assertThat(status(id)).isEqualTo("pending");
    }

    // ---- only their own cancel ------------------------------------------------------------------

    @Test
    void whoeverAskedCancelsTheirOwnAndNobodyElseDoes() {
        UUID sale = sale();
        String id = voidOf(sale);
        assertThat(cancel(id, new RetailTestSupport(http, t), SELLER, "*")
                        .getStatusCode()
                        .value())
                .as("a colleague does not even learn that it is there")
                .isEqualTo(404);
        assertThat(cancel(id, new RetailTestSupport(http, t), CHECKER, "*")
                        .getStatusCode()
                        .value())
                .as("an approver sees it, and cancelling is not theirs")
                .isEqualTo(403);
        assertThat(status(id)).isEqualTo("pending");

        ResponseEntity<JsonNode> done = cancel(id, seller, SELLER, "*");
        assertThat(done.getStatusCode().value()).as("%s", done.getBody()).isEqualTo(200);
        assertThat(done.getBody().get("status").asString()).isEqualTo("cancelled");
        assertThat(seller.get("/sales/" + sale, ADMIN).getBody().get("status").asString())
                .isEqualTo("completed");
    }

    @Test
    void nothingElseOfTheApprovalsOpensWithoutTheRightToReadThem() {
        String id = expense(seller, hq, 5_000);
        for (ResponseEntity<JsonNode> refused : List.of(
                call(HttpMethod.GET, "/approvals", seller, SELLER, "*"),
                call(HttpMethod.GET, "/approvals/" + id, seller, SELLER, "*"),
                call(HttpMethod.POST, "/approvals/" + id + "/approve", seller, SELLER, "*"),
                call(HttpMethod.POST, "/approvals/" + id + "/reject", seller, SELLER, "*"))) {
            assertThat(refused.getStatusCode().value())
                    .as("%s", refused.getBody())
                    .isEqualTo(403);
        }
        assertThat(status(id)).isEqualTo("pending");
    }

    // ---- at the same moment as an approval --------------------------------------------------------

    /** Both wait for the request, {@code first} ahead of {@code second}; the answers in that order. */
    List<ResponseEntity<JsonNode>> together(
            String id, Supplier<ResponseEntity<JsonNode>> first, Supplier<ResponseEntity<JsonNode>> second)
            throws Exception {
        try (Connection holder = TestDatabase.ownerDataSource().getConnection()) {
            holder.setAutoCommit(false);
            HeldLocks.run(holder, "SELECT 1 FROM approval_requests WHERE id = ? FOR UPDATE", UUID.fromString(id));
            CompletableFuture<ResponseEntity<JsonNode>> one = HeldLocks.sentAndWaitingFor(holder, first);
            CompletableFuture<ResponseEntity<JsonNode>> two = HeldLocks.sentAndWaitingBehind(holder, second);
            holder.commit();
            return List.of(one.get(20, TimeUnit.SECONDS), two.get(20, TimeUnit.SECONDS));
        }
    }

    @Test
    void anApprovalThatComesFirstWinsAndWhoeverCancelsIsToldSo() throws Exception {
        UUID sale = sale();
        String id = voidOf(sale);
        RetailTestSupport checker = new RetailTestSupport(http, t);
        List<ResponseEntity<JsonNode>> answers = together(
                id,
                () -> call(HttpMethod.POST, "/approvals/" + id + "/approve", checker, CHECKER, "*"),
                () -> cancel(id, seller, SELLER, "*"));
        assertThat(answers.get(0).getStatusCode().value())
                .as("%s", answers.get(0).getBody())
                .isEqualTo(200);
        assertThat(answers.get(1).getStatusCode().value()).isEqualTo(409);
        assertThat(answers.get(1).getBody().get("code").asString()).isEqualTo("invalid_status_transition");
        assertThat(answers.get(1).getBody().get("detail").asString())
                .isEqualTo("This request was approved before you cancelled it, so it was not cancelled.");
        assertThat(status(id)).isEqualTo("approved");
        assertThat(seller.get("/sales/" + sale, ADMIN).getBody().get("status").asString())
                .isEqualTo("voided");
    }

    @Test
    void aCancelThatComesFirstWinsAndTheApproverIsToldSo() throws Exception {
        UUID sale = sale();
        String id = voidOf(sale);
        RetailTestSupport checker = new RetailTestSupport(http, t);
        List<ResponseEntity<JsonNode>> answers = together(
                id,
                () -> cancel(id, seller, SELLER, "*"),
                () -> call(HttpMethod.POST, "/approvals/" + id + "/approve", checker, CHECKER, "*"));
        assertThat(answers.get(0).getStatusCode().value())
                .as("%s", answers.get(0).getBody())
                .isEqualTo(200);
        assertThat(answers.get(1).getStatusCode().value()).isEqualTo(409);
        assertThat(answers.get(1).getBody().get("detail").asString())
                .isEqualTo("Whoever asked cancelled this request, so it was not carried out.");
        assertThat(status(id)).isEqualTo("cancelled");
        assertThat(seller.get("/sales/" + sale, ADMIN).getBody().get("status").asString())
                .isEqualTo("completed");
    }

    // ---- the sale says it waits -------------------------------------------------------------------

    @Test
    void theSaleSaysThatItsDeletionWaitsUntilItIsAnswered() {
        UUID sale = sale();
        assertThat(seller.get("/sales/" + sale, ADMIN).getBody().has("waiting")).isFalse();
        String id = voidOf(sale);

        JsonNode own = seller.get("/sales/" + sale, ADMIN).getBody().get("waiting");
        assertThat(own).as("the sale says it").isNotNull();
        assertThat(own.size()).isEqualTo(1);
        assertThat(own.get(0).get("approval_id").asString()).isEqualTo(id);
        assertThat(own.get(0).get("action_type").asString()).isEqualTo("retail_sale_void");
        assertThat(own.get(0).get("may_cancel").asBoolean()).isTrue();

        JsonNode other = new RetailTestSupport(http, t)
                .get("/sales/" + sale, ADMIN)
                .getBody()
                .get("waiting");
        assertThat(other.get(0).get("may_cancel").asBoolean()).isFalse();

        assertThat(cancel(id, seller, SELLER, "*").getStatusCode().value()).isEqualTo(200);
        assertThat(seller.get("/sales/" + sale, ADMIN).getBody().has("waiting")).isFalse();
    }

    // ---- who has the page in the menu ----------------------------------------------------------------

    boolean asks(String permissions) {
        ResponseEntity<JsonNode> me = call(HttpMethod.GET, "/me", seller, permissions, "*");
        assertThat(me.getStatusCode().value()).as("%s", me.getBody()).isEqualTo(200);
        assertThat(me.getBody().has("asks_approval")).as("the field").isTrue();
        return me.getBody().get("asks_approval").asBoolean();
    }

    @Test
    void onlySomebodyWhoCanSendSomethingForApprovalHasTheEntry() {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, phone_e164, status)"
                        + " VALUES (?, ?, 'staff', 'Test Seller 01', '+256700000061', 'active')")
                .params(seller.userId(), t.tenantId())
                .update();
        assertThat(asks(SELLER)).isTrue();
        assertThat(asks("retail.stock.read")).as("may send nothing").isFalse();
        assertThat(asks("lending.loans.write_off_request"))
                .as("the business does not lend")
                .isFalse();
        rule("retail_sale_void", false);
        assertThat(asks(SELLER)).as("an expense still asks").isTrue();
        String id = expense(seller, hq, 5_000);
        rule("retail_expense", false);
        assertThat(asks(SELLER)).as("one of theirs still waits").isTrue();
        assertThat(cancel(id, seller, SELLER, "*").getStatusCode().value()).isEqualTo(200);
        assertThat(asks(SELLER))
                .as("nothing of theirs asks any more, and nothing waits")
                .isFalse();
    }
}
