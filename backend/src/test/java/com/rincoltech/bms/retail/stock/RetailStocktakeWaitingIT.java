package com.rincoltech.bms.retail.stock;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.Api.Role;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1069, owner requirements of 12 Dec (ADR-158), with the seeded roles signed in for real: the owner, a branch manager
 * and a supervisor see the app's number while counting, a seller stays blind; anyone who may count but not commit saves the
 * count as waiting for the owner and stock does not change; the owner lists the waiting counts, approves one with each line
 * taken from the count or kept at the app's number, or sends it back with a note; a manager or a supervisor can never approve
 * or send back. The audit names who counted and who approved. Fabricated data.
 */
class RetailStocktakeWaitingIT extends IntegrationTest {

    static final String R = "/api/v1/retail";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport retail;
    Api api;
    UUID hq;
    UUID soap;
    UUID salt;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-count-waiting", false, true);
        retail = new RetailTestSupport(http, t);
        api = Api.tenant(http, t.slug());
        hq = t.headOffice();
        soap = retail.product("WT-1", 1_000, 1_500);
        salt = retail.product("WT-2", 500, 800);
        retail.stockUp(hq, soap, "12");
        retail.stockUp(hq, salt, "5");
    }

    record Person(UUID id, String token) {}

    Person signIn(String name, Role role) {
        String email = Api.email(name);
        UUID id = Api.staff(t, email, role);
        return new Person(id, api.signIn(id, email, Api.PASSWORD, null).accessToken());
    }

    Person owner() {
        return signIn("owner", new Role("tenant_admin", null));
    }

    ResponseEntity<JsonNode> get(String path, Person who) {
        return api.get(R + path, who.token());
    }

    ResponseEntity<JsonNode> post(String path, Object body, Person who) {
        return api.call(HttpMethod.POST, R + path, body, who.token(), Map.of());
    }

    /** 10 soap (2 fewer than the app) and 5 salt (as the app) at head office. */
    ResponseEntity<JsonNode> count(Person who) {
        return post(
                "/stocktakes",
                Map.of(
                        "branch_id",
                        hq,
                        "lines",
                        List.of(
                                Map.of("product_id", soap, "counted_qty", "10"),
                                Map.of("product_id", salt, "counted_qty", "3"))),
                who);
    }

    BigDecimal stockAt(UUID product) {
        return TestDatabase.owner()
                .sql("SELECT coalesce(sum(qty), 0) FROM retail_stock_balances WHERE branch_id = ? AND product_id = ?")
                .params(hq, product)
                .query(BigDecimal.class)
                .single();
    }

    List<String> rolesHolding(String permission) {
        return TestDatabase.owner()
                .sql("SELECT role_key FROM role_permissions WHERE permission_key = ? ORDER BY role_key")
                .param(permission)
                .query(String.class)
                .list();
    }

    static void status(ResponseEntity<JsonNode> r, HttpStatus expected) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(expected);
    }

    @Test
    void theSeededRolesSeeCountAndApproveAsTheOwnerAsked() {
        // V168: the demo business's shared login (demo_shop, issue #1106) holds the owner's retail permissions too.
        assertThat(rolesHolding("retail.stocktake.see_expected"))
                .containsExactly("branch_manager", "demo_shop", "retail_supervisor", "tenant_admin");
        assertThat(rolesHolding("retail.stocktake.count"))
                .containsExactly(
                        "branch_manager",
                        "demo_shop",
                        "retail_sales",
                        "retail_storekeeper",
                        "retail_supervisor",
                        "tenant_admin");
        // Managers and supervisors never approve: only the owner (and the demo shop's owner login) and a storekeeper
        // hold commit.
        assertThat(rolesHolding("retail.stocktake.commit"))
                .containsExactly("demo_shop", "retail_storekeeper", "tenant_admin");
        assertThat(TestDatabase.owner()
                        .sql("SELECT is_money_moving FROM permissions WHERE key = 'retail.stocktake.count'")
                        .query(Boolean.class)
                        .single())
                .isFalse();
    }

    @Test
    void theOwnerTheManagerAndTheSupervisorSeeTheAppNumberAndASellerStaysBlind() {
        for (Person who : List.of(
                owner(),
                signIn("manager", new Role("branch_manager", hq)),
                signIn("supervisor", new Role("retail_supervisor", hq)))) {
            ResponseEntity<JsonNode> r = get("/stocktakes/expected?branch_id=" + hq, who);
            status(r, HttpStatus.OK);
            assertThat(r.getBody().toString()).contains("12.000");
        }
        ResponseEntity<JsonNode> seller =
                get("/stocktakes/expected?branch_id=" + hq, signIn("seller", new Role("retail_sales", hq)));
        status(seller, HttpStatus.FORBIDDEN);
        assertThat(seller.getBody().toString()).doesNotContain("12.000");
    }

    @Test
    void aCountByAManagerWaitsForTheOwnerAndStockDoesNotChange() {
        Person manager = signIn("manager", new Role("branch_manager", hq));
        ResponseEntity<JsonNode> r = count(manager);

        status(r, HttpStatus.CREATED);
        assertThat(r.getBody().get("status").asString()).isEqualTo("waiting");
        assertThat(r.getBody().get("created_by").asString())
                .isEqualTo(manager.id().toString());
        assertThat(stockAt(soap)).isEqualByComparingTo("12");
        assertThat(stockAt(salt)).isEqualByComparingTo("5");

        // Even a count kept on the phone and sent with commit only waits.
        Person seller = signIn("seller", new Role("retail_sales", hq));
        ResponseEntity<JsonNode> kept = post(
                "/stocktakes",
                Map.of(
                        "branch_id",
                        hq,
                        "commit",
                        true,
                        "lines",
                        List.of(Map.of("product_id", soap, "counted_qty", "11"))),
                seller);
        status(kept, HttpStatus.CREATED);
        assertThat(kept.getBody().get("status").asString()).isEqualTo("waiting");
        assertThat(stockAt(soap)).isEqualByComparingTo("12");

        // The counter sees their own waiting count; the owner's list has both, with who counted and the differences.
        JsonNode mine = get("/stocktakes/mine?branch_id=" + hq, manager).getBody();
        assertThat(mine).hasSize(1);
        assertThat(mine.get(0).get("status").asString()).isEqualTo("waiting");
        JsonNode waiting = get("/stocktakes/waiting?branch_id=" + hq, owner()).getBody();
        assertThat(waiting).hasSize(2);
        JsonNode first = waiting.get(0);
        assertThat(first.get("id").asString()).isEqualTo(RetailTestSupport.id(r).toString());
        assertThat(first.get("created_by").asString()).isEqualTo(manager.id().toString());
        assertThat(first.get("counted_by_name").asString()).startsWith("Test Staff manager");
        assertThat(first.get("lines").asInt()).isEqualTo(2);
        assertThat(first.get("differences").asInt()).isEqualTo(2);
        assertThat(first.get("created_at").isNull()).isFalse();
        // Review of #1071: the owner's list covers every branch when none is named, each row with its branch's name.
        JsonNode everywhere = get("/stocktakes/waiting", owner()).getBody();
        assertThat(everywhere).hasSize(2);
        assertThat(everywhere.get(0).get("branch_id").asString()).isEqualTo(hq.toString());
        assertThat(everywhere.get(0).get("branch_name").asString()).isNotBlank();
    }

    /** True when the field is left out or null: a blind counter never reads it. */
    static boolean absent(JsonNode node, String field) {
        return node.path(field).isMissingNode() || node.path(field).isNull();
    }

    @Test
    void aSellerNeverReadsTheAppNumberOrTheDifferenceOnAnyCountRoute() {
        // Review of #1071 (ADR-158): blind means the count screen and every count route, not only the expected route.
        Person seller = signIn("seller", new Role("retail_sales", hq));
        ResponseEntity<JsonNode> saved = count(seller);
        status(saved, HttpStatus.CREATED);
        UUID id = RetailTestSupport.id(saved);

        ResponseEntity<JsonNode> byId = get("/stocktakes/" + id, seller);
        status(byId, HttpStatus.OK);
        for (JsonNode body : List.of(saved.getBody(), byId.getBody())) {
            assertThat(body.get("lines")).hasSize(2);
            for (JsonNode line : body.get("lines")) {
                assertThat(absent(line, "expected_qty")).as("%s", line).isTrue();
                assertThat(absent(line, "variance_qty")).as("%s", line).isTrue();
                assertThat(absent(line, "committed_variance_qty"))
                        .as("%s", line)
                        .isTrue();
                assertThat(line.get("counted_qty").asString()).isNotBlank();
            }
            assertThat(body.toString()).doesNotContain("12.000").doesNotContain("5.000");
        }
        JsonNode mine = get("/stocktakes/mine?branch_id=" + hq, seller).getBody();
        assertThat(mine).hasSize(1);
        assertThat(absent(mine.get(0), "differences")).isTrue();
        assertThat(mine.get(0).get("lines").asInt()).isEqualTo(2);

        // A manager, who sees the app's number while counting, and the owner, who approves, read both.
        Person manager = signIn("manager", new Role("branch_manager", hq));
        JsonNode own = count(manager).getBody();
        assertThat(own.get("lines").get(0).get("expected_qty").asString()).isNotBlank();
        assertThat(get("/stocktakes/mine?branch_id=" + hq, manager)
                        .getBody()
                        .get(0)
                        .get("differences")
                        .asInt())
                .isEqualTo(2);
        JsonNode forOwner = get("/stocktakes/" + id, owner()).getBody();
        assertThat(forOwner.toString()).contains("12.000").contains("-2.000");
    }

    @Test
    void twoWaitingCountsOfOneItemMoveItOnceAndTheSecondCanKeepTheAppNumber() {
        // Review of #1071: both counts measured soap against 12. Approving both would take 2 and then 1 more away.
        Person manager = signIn("manager", new Role("branch_manager", hq));
        UUID first = RetailTestSupport.id(count(manager));
        Person seller = signIn("seller", new Role("retail_sales", hq));
        UUID second = RetailTestSupport.id(post(
                "/stocktakes",
                Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", soap, "counted_qty", "11"))),
                seller));
        Person owner = owner();

        status(post("/stocktakes/" + second + "/commit", Map.of(), owner), HttpStatus.OK);
        assertThat(stockAt(soap)).isEqualByComparingTo("11");

        ResponseEntity<JsonNode> refused = post("/stocktakes/" + first + "/commit", Map.of(), owner);
        status(refused, HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("stock_moved_since_count");
        assertThat(refused.getBody().get("product_ids").toString()).contains(soap.toString());
        assertThat(refused.getBody().get("product_ids").toString()).doesNotContain(salt.toString());
        assertThat(stockAt(soap)).isEqualByComparingTo("11");
        assertThat(stockAt(salt)).isEqualByComparingTo("5");

        // The owner keeps the app number for soap and approves again: only salt moves.
        status(
                post("/stocktakes/" + first + "/commit", Map.of("keep_app_number", List.of(soap)), owner),
                HttpStatus.OK);
        assertThat(stockAt(soap)).isEqualByComparingTo("11");
        assertThat(stockAt(salt)).isEqualByComparingTo("3");
    }

    @Test
    void twoWaitingCountsOfOneItemMoveItOnceWhicheverIsApprovedFirst() {
        // Re-review of #1071: the older count approved first, then the newer one, which measured soap against the same
        // 12.
        Person manager = signIn("manager", new Role("branch_manager", hq));
        UUID older = RetailTestSupport.id(count(manager));
        Person seller = signIn("seller", new Role("retail_sales", hq));
        UUID newer = RetailTestSupport.id(post(
                "/stocktakes",
                Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", soap, "counted_qty", "11"))),
                seller));
        Person owner = owner();

        status(post("/stocktakes/" + older + "/commit", Map.of(), owner), HttpStatus.OK);
        assertThat(stockAt(soap)).isEqualByComparingTo("10");

        ResponseEntity<JsonNode> refused = post("/stocktakes/" + newer + "/commit", Map.of(), owner);
        status(refused, HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("stock_moved_since_count");
        assertThat(refused.getBody().get("product_ids").toString()).contains(soap.toString());
        assertThat(stockAt(soap)).isEqualByComparingTo("10");
    }

    @Test
    void aCountRecordedWhileAnotherCountOfTheItemIsApprovedNeverMovesItTwice() throws Exception {
        // Re-review of #1071: the new count reads the app's number under the balance lock, so it either waits for the
        // approval
        // and measures against its result, or is recorded first and its own approval is refused. Soap is never taken to
        // 9.
        Person owner = owner();
        Person manager = signIn("manager", new Role("branch_manager", hq));
        Person seller = signIn("seller", new Role("retail_sales", hq));
        for (int round = 0; round < 6; round++) {
            UUID item = retail.product("WR-" + round, 1_000, 1_500);
            retail.stockUp(hq, item, "12");
            UUID first = RetailTestSupport.id(post(
                    "/stocktakes",
                    Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", item, "counted_qty", "10"))),
                    manager));

            List<ResponseEntity<JsonNode>> answers = atOnce(
                    () -> post("/stocktakes/" + first + "/commit", Map.of(), owner),
                    () -> post(
                            "/stocktakes",
                            Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", item, "counted_qty", "11"))),
                            seller));
            status(answers.get(0), HttpStatus.OK);
            status(answers.get(1), HttpStatus.CREATED);
            UUID second = RetailTestSupport.id(answers.get(1));

            ResponseEntity<JsonNode> approved = post("/stocktakes/" + second + "/commit", Map.of(), owner);
            assertThat(approved.getStatusCode().value())
                    .as("%s", approved.getBody())
                    .isIn(200, 409);
            assertThat(stockAt(item))
                    .as("round %d, %s", round, approved.getBody())
                    .isEqualByComparingTo(approved.getStatusCode().value() == 200 ? "11" : "10");
        }
    }

    long waitingOnALock() {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM pg_locks WHERE NOT granted")
                .query(Long.class)
                .single();
    }

    @Test
    void aCountSavedWhileTheApprovalHoldsTheItemsLockWaitsForIt() throws Exception {
        // Review of #1071 at 3fd62d1, the race forced rather than left to timing: the test holds soap's balance lock,
        // so
        // the approval stops on it, and the new count is sent meanwhile. Before the fix the count read 12 without the
        // lock, answered at once and was dated after the approval began, so approving it later took its difference on
        // top of the first: 12, then 10, then 9. With the fix it waits for the approval's lock.
        UUID first = RetailTestSupport.id(post(
                "/stocktakes",
                Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", soap, "counted_qty", "10"))),
                signIn("manager", new Role("branch_manager", hq))));
        Person seller = signIn("seller", new Role("retail_sales", hq));
        Person owner = owner();
        ExecutorService pool = Executors.newFixedThreadPool(2);
        ResponseEntity<JsonNode> approved;
        UUID second;
        try (java.sql.Connection hold = TestDatabase.ownerDataSource().getConnection()) {
            hold.setAutoCommit(false);
            try (java.sql.PreparedStatement lock = hold.prepareStatement(
                    "SELECT qty FROM retail_stock_balances WHERE branch_id = ? AND product_id = ? FOR UPDATE")) {
                lock.setObject(1, hq);
                lock.setObject(2, soap);
                lock.executeQuery().close();
            }
            Future<ResponseEntity<JsonNode>> approve =
                    pool.submit(() -> post("/stocktakes/" + first + "/commit", Map.of(), owner));
            long until = System.currentTimeMillis() + 20_000;
            while (waitingOnALock() < 1 && System.currentTimeMillis() < until) {
                Thread.sleep(20);
            }
            assertThat(waitingOnALock())
                    .as("the approval waits on the balance lock")
                    .isGreaterThanOrEqualTo(1L);
            Future<ResponseEntity<JsonNode>> count = pool.submit(() -> post(
                    "/stocktakes",
                    Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", soap, "counted_qty", "11"))),
                    seller));
            until = System.currentTimeMillis() + 20_000;
            while (!count.isDone() && waitingOnALock() < 2 && System.currentTimeMillis() < until) {
                Thread.sleep(20);
            }
            assertThat(count.isDone())
                    .as("the count waits for the approval's lock")
                    .isFalse();
            hold.rollback();
            approved = approve.get();
            second = RetailTestSupport.id(count.get());
        } finally {
            pool.shutdownNow();
        }
        status(approved, HttpStatus.OK);
        assertThat(stockAt(soap)).isEqualByComparingTo("10");

        ResponseEntity<JsonNode> then = post("/stocktakes/" + second + "/commit", Map.of(), owner);
        if (then.getStatusCode().value() == 200) {
            // The count measured against the 10 the approval left, so its 1 more is the only difference taken.
            BigDecimal measured = TestDatabase.owner()
                    .sql("SELECT expected_qty FROM retail_stocktake_lines WHERE stocktake_id = ?")
                    .param(second)
                    .query(BigDecimal.class)
                    .single();
            assertThat(measured).isEqualByComparingTo("10");
            assertThat(stockAt(soap)).isEqualByComparingTo("11");
        } else {
            status(then, HttpStatus.CONFLICT);
            assertThat(then.getBody().get("code").asString()).isEqualTo("stock_moved_since_count");
            assertThat(stockAt(soap)).isEqualByComparingTo("10");
        }
    }

    @Test
    void theFirstCountOfANeverHeldItemRacingAnApprovalNeverMovesItTwice() throws Exception {
        // Re-review of #1071 at 46d12e0: an item the branch never held has no balance row, so recording a count makes
        // one at 0
        // to lock. A second count recorded while the first is approved waits for it, or is refused on its own approval.
        Person owner = owner();
        Person manager = signIn("manager", new Role("branch_manager", hq));
        Person seller = signIn("seller", new Role("retail_sales", hq));
        for (int round = 0; round < 6; round++) {
            UUID item = retail.product("WN-" + round, 1_000, 1_500);
            UUID first = RetailTestSupport.id(post(
                    "/stocktakes",
                    Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", item, "counted_qty", "3"))),
                    manager));

            List<ResponseEntity<JsonNode>> answers = atOnce(
                    () -> post("/stocktakes/" + first + "/commit", Map.of(), owner),
                    () -> post(
                            "/stocktakes",
                            Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", item, "counted_qty", "4"))),
                            seller));
            status(answers.get(0), HttpStatus.OK);
            status(answers.get(1), HttpStatus.CREATED);
            UUID second = RetailTestSupport.id(answers.get(1));

            ResponseEntity<JsonNode> approved = post("/stocktakes/" + second + "/commit", Map.of(), owner);
            assertThat(approved.getStatusCode().value())
                    .as("%s", approved.getBody())
                    .isIn(200, 409);
            assertThat(stockAt(item))
                    .as("round %d, %s", round, approved.getBody())
                    .isEqualByComparingTo(approved.getStatusCode().value() == 200 ? "4" : "3");
        }
    }

    @Test
    void theFirstCountOfANeverHeldItemSavedWhileItIsApprovedWaitsForIt() throws Exception {
        // Review of #1071 at 46d12e0: an item the branch has never held has no balance row, so a count that only locked
        // an existing row read 0 at once while the item's first count was being approved. The test stands for that
        // moment: it removes the empty row (as for a count saved before this change) and holds an unfinished insert of
        // it, so the approval, which makes the row, stops on it while the new count is sent. With the fix the count
        // makes the row through the ledger too, so it waits, and the item never moves twice.
        UUID oil = retail.product("WT-3", 2_000, 2_600);
        UUID first = RetailTestSupport.id(post(
                "/stocktakes",
                Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", oil, "counted_qty", "10"))),
                signIn("manager", new Role("branch_manager", hq))));
        TestDatabase.owner()
                .sql("DELETE FROM retail_stock_balances WHERE branch_id = ? AND product_id = ? AND qty = 0")
                .params(hq, oil)
                .update();
        Person seller = signIn("seller", new Role("retail_sales", hq));
        Person owner = owner();
        ExecutorService pool = Executors.newFixedThreadPool(2);
        ResponseEntity<JsonNode> approved;
        UUID second;
        try (java.sql.Connection hold = TestDatabase.ownerDataSource().getConnection()) {
            hold.setAutoCommit(false);
            try (java.sql.PreparedStatement insert = hold.prepareStatement(
                    "INSERT INTO retail_stock_balances (tenant_id, branch_id, product_id, avg_cost_minor) VALUES (?, ?, ?, 0)")) {
                insert.setObject(1, t.tenantId());
                insert.setObject(2, hq);
                insert.setObject(3, oil);
                insert.executeUpdate();
            }
            Future<ResponseEntity<JsonNode>> approve =
                    pool.submit(() -> post("/stocktakes/" + first + "/commit", Map.of(), owner));
            long until = System.currentTimeMillis() + 20_000;
            while (waitingOnALock() < 1 && System.currentTimeMillis() < until) {
                Thread.sleep(20);
            }
            assertThat(waitingOnALock())
                    .as("the approval waits to make the balance row")
                    .isGreaterThanOrEqualTo(1L);
            Future<ResponseEntity<JsonNode>> count = pool.submit(() -> post(
                    "/stocktakes",
                    Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", oil, "counted_qty", "11"))),
                    seller));
            until = System.currentTimeMillis() + 20_000;
            while (!count.isDone() && waitingOnALock() < 2 && System.currentTimeMillis() < until) {
                Thread.sleep(20);
            }
            assertThat(count.isDone())
                    .as("the count of the never-held item waits too, instead of reading 0")
                    .isFalse();
            hold.rollback();
            approved = approve.get();
            second = RetailTestSupport.id(count.get());
        } finally {
            pool.shutdownNow();
        }
        status(approved, HttpStatus.OK);
        assertThat(stockAt(oil)).isEqualByComparingTo("10");

        ResponseEntity<JsonNode> then = post("/stocktakes/" + second + "/commit", Map.of(), owner);
        if (then.getStatusCode().value() == 200) {
            // The count measured against the 10 the approval left, so its 1 more is the only difference taken.
            assertThat(stockAt(oil)).isEqualByComparingTo("11");
        } else {
            // The count made the row first and read 0; the approval then moved the item, so the count is refused.
            status(then, HttpStatus.CONFLICT);
            assertThat(then.getBody().get("code").asString()).isEqualTo("stock_moved_since_count");
            assertThat(stockAt(oil)).isEqualByComparingTo("10");
        }
    }

    /** The two calls sent at the same moment, each on its own thread and so its own transaction. */
    List<ResponseEntity<JsonNode>> atOnce(
            java.util.concurrent.Callable<ResponseEntity<JsonNode>> a,
            java.util.concurrent.Callable<ResponseEntity<JsonNode>> b)
            throws Exception {
        CountDownLatch go = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            List<Future<ResponseEntity<JsonNode>>> calls = new java.util.ArrayList<>();
            for (java.util.concurrent.Callable<ResponseEntity<JsonNode>> c : List.of(a, b)) {
                calls.add(pool.submit(() -> {
                    go.await();
                    return c.call();
                }));
            }
            go.countDown();
            List<ResponseEntity<JsonNode>> out = new java.util.ArrayList<>();
            for (Future<ResponseEntity<JsonNode>> f : calls) {
                out.add(f.get());
            }
            return out;
        } finally {
            pool.shutdownNow();
        }
    }

    long adjustments(UUID stocktake) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM retail_stock_movements WHERE source_id = ? AND kind = 'adjustment'")
                .param(stocktake)
                .query(Long.class)
                .single();
    }

    @Test
    void twoApproversAtOnceMoveStockOnce() throws Exception {
        UUID id = RetailTestSupport.id(count(signIn("seller", new Role("retail_sales", hq))));
        Person owner = owner();
        Person keeper = signIn("keeper", new Role("retail_storekeeper", hq));

        List<ResponseEntity<JsonNode>> answers = atOnce(
                () -> post("/stocktakes/" + id + "/commit", Map.of(), owner),
                () -> post("/stocktakes/" + id + "/commit", Map.of(), keeper));

        assertThat(answers.stream().map(r -> r.getStatusCode().value()))
                .as("%s", answers)
                .containsExactlyInAnyOrder(200, 409);
        assertThat(stockAt(soap)).isEqualByComparingTo("10");
        assertThat(stockAt(salt)).isEqualByComparingTo("3");
        assertThat(adjustments(id)).isEqualTo(2L);
    }

    @Test
    void anApprovalRacingASendBackLetsOnlyOneWin() throws Exception {
        UUID id = RetailTestSupport.id(count(signIn("seller", new Role("retail_sales", hq))));
        Person owner = owner();
        Person keeper = signIn("keeper", new Role("retail_storekeeper", hq));

        List<ResponseEntity<JsonNode>> answers = atOnce(
                () -> post("/stocktakes/" + id + "/commit", Map.of(), owner),
                () -> post("/stocktakes/" + id + "/send-back", Map.of("note", "Count the soap again"), keeper));

        assertThat(answers.stream().map(r -> r.getStatusCode().value()))
                .as("%s", answers)
                .containsExactlyInAnyOrder(200, 409);
        String state = TestDatabase.owner()
                .sql("SELECT status FROM retail_stocktakes WHERE id = ?")
                .param(id)
                .query(String.class)
                .single();
        boolean approved = answers.get(0).getStatusCode().value() == 200;
        assertThat(state).isEqualTo(approved ? "committed" : "sent_back");
        assertThat(stockAt(soap)).isEqualByComparingTo(approved ? "10" : "12");
        assertThat(adjustments(id)).isEqualTo(approved ? 2L : 0L);
    }

    @Test
    void aManagerAndASupervisorCannotApproveOrSendBackOrListTheWaitingCounts() {
        UUID id = RetailTestSupport.id(count(signIn("seller", new Role("retail_sales", hq))));
        for (Person who : List.of(
                signIn("manager", new Role("branch_manager", hq)),
                signIn("supervisor", new Role("retail_supervisor", hq)))) {
            status(post("/stocktakes/" + id + "/commit", Map.of(), who), HttpStatus.FORBIDDEN);
            status(post("/stocktakes/" + id + "/send-back", Map.of("note", "Count again"), who), HttpStatus.FORBIDDEN);
            status(get("/stocktakes/waiting?branch_id=" + hq, who), HttpStatus.FORBIDDEN);
        }
        assertThat(stockAt(soap)).isEqualByComparingTo("12");
        assertThat(TestDatabase.owner()
                        .sql("SELECT status FROM retail_stocktakes WHERE id = ?")
                        .param(id)
                        .query(String.class)
                        .single())
                .isEqualTo("waiting");
    }

    @Test
    void theOwnerApprovesTakingOneLineAndKeepingTheAppNumberOfTheOther() {
        Person manager = signIn("manager", new Role("branch_manager", hq));
        UUID id = RetailTestSupport.id(count(manager));
        Person owner = owner();

        // Salt went from 5 to 3: not a big drop. Soap is taken from the count, salt kept at the app's number.
        ResponseEntity<JsonNode> r = post(
                "/stocktakes/" + id + "/commit",
                Map.of("acknowledged", List.of(), "keep_app_number", List.of(salt)),
                owner);

        status(r, HttpStatus.OK);
        assertThat(r.getBody().get("status").asString()).isEqualTo("committed");
        assertThat(r.getBody().get("created_by").asString())
                .isEqualTo(manager.id().toString());
        assertThat(r.getBody().get("committed_by").asString())
                .isEqualTo(owner.id().toString());
        assertThat(stockAt(soap)).isEqualByComparingTo("10");
        assertThat(stockAt(salt)).isEqualByComparingTo("5");
        for (JsonNode line : r.getBody().get("lines")) {
            boolean isSalt = line.get("product_id").asString().equals(salt.toString());
            assertThat(line.get("kept_app_number").asBoolean()).isEqualTo(isSalt);
            assertThat(line.get("committed_variance_qty").asString()).isEqualTo(isSalt ? "0.000" : "-2.000");
        }
        // The audit names who counted, the actor is who approved, and the item's movements carry the soap adjustment.
        Map<String, Object> audit = TestDatabase.owner()
                .sql("SELECT actor_user_id, data::text AS data FROM audit_log"
                        + " WHERE tenant_id = ? AND action = 'retail.stocktake.committed' AND entity_id = ?")
                .params(t.tenantId(), id)
                .query()
                .singleRow();
        assertThat(audit.get("actor_user_id")).isEqualTo(owner.id());
        assertThat(audit.get("data").toString())
                .contains("waiting")
                .contains(manager.id().toString())
                .contains("kept_app_number_lines");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_stock_movements WHERE source_id = ? AND kind = 'adjustment'")
                        .param(id)
                        .query(Long.class)
                        .single())
                .isEqualTo(1L);
        // Approved once: a second approval is refused, and the list is empty.
        status(post("/stocktakes/" + id + "/commit", Map.of(), owner), HttpStatus.CONFLICT);
        assertThat(get("/stocktakes/waiting?branch_id=" + hq, owner).getBody()).isEmpty();
    }

    @Test
    void aStorekeeperMayApproveAWaitingCountAsTheOwnerDoes() {
        UUID id = RetailTestSupport.id(count(signIn("seller", new Role("retail_sales", hq))));
        Person keeper = signIn("keeper", new Role("retail_storekeeper", hq));

        status(post("/stocktakes/" + id + "/commit", Map.of(), keeper), HttpStatus.OK);
        assertThat(stockAt(soap)).isEqualByComparingTo("10");
        assertThat(stockAt(salt)).isEqualByComparingTo("3");
        // A storekeeper's own count is a draft to review and save, as before.
        ResponseEntity<JsonNode> own = count(keeper);
        status(own, HttpStatus.CREATED);
        assertThat(own.getBody().get("status").asString()).isEqualTo("draft");
    }

    @Test
    void theOwnerSendsACountBackWithANoteAndTheCounterSeesIt() {
        Person seller = signIn("seller", new Role("retail_sales", hq));
        UUID id = RetailTestSupport.id(count(seller));
        Person owner = owner();

        assertThat(post("/stocktakes/" + id + "/send-back", Map.of("note", " "), owner)
                        .getStatusCode()
                        .value())
                .as("a note is needed")
                .isEqualTo(422);
        ResponseEntity<JsonNode> r =
                post("/stocktakes/" + id + "/send-back", Map.of("note", "Count the soap again"), owner);

        status(r, HttpStatus.OK);
        assertThat(r.getBody().get("status").asString()).isEqualTo("sent_back");
        assertThat(r.getBody().get("sent_back_note").asString()).isEqualTo("Count the soap again");
        assertThat(r.getBody().get("sent_back_by").asString())
                .isEqualTo(owner.id().toString());
        assertThat(stockAt(soap)).isEqualByComparingTo("12");
        assertThat(get("/stocktakes/waiting?branch_id=" + hq, owner).getBody()).isEmpty();
        JsonNode mine = get("/stocktakes/mine?branch_id=" + hq, seller).getBody();
        assertThat(mine).hasSize(1);
        assertThat(mine.get(0).get("status").asString()).isEqualTo("sent_back");
        assertThat(mine.get(0).get("sent_back_note").asString()).isEqualTo("Count the soap again");
        assertThat(TestDatabase.owner()
                        .sql(
                                "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'retail.stocktake.sent_back'"
                                        + " AND entity_id = ? AND actor_user_id = ?")
                        .params(t.tenantId(), id, owner.id())
                        .query(Long.class)
                        .single())
                .isEqualTo(1L);
        // A count sent back is final: it cannot be approved, and the counter's next count clears the note.
        status(post("/stocktakes/" + id + "/commit", Map.of(), owner), HttpStatus.CONFLICT);
        assertThat(stockAt(soap)).isEqualByComparingTo("12");
        status(count(seller), HttpStatus.CREATED);
        JsonNode after = get("/stocktakes/mine?branch_id=" + hq, seller).getBody();
        assertThat(after).hasSize(1);
        assertThat(after.get(0).get("status").asString()).isEqualTo("waiting");
    }
}
