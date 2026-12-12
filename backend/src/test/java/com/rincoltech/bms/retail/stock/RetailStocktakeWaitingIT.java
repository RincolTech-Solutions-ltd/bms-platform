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
        assertThat(rolesHolding("retail.stocktake.see_expected"))
                .containsExactly("branch_manager", "retail_supervisor", "tenant_admin");
        assertThat(rolesHolding("retail.stocktake.count"))
                .containsExactly(
                        "branch_manager", "retail_sales", "retail_storekeeper", "retail_supervisor", "tenant_admin");
        // Managers and supervisors never approve: only the owner and a storekeeper hold commit.
        assertThat(rolesHolding("retail.stocktake.commit")).containsExactly("retail_storekeeper", "tenant_admin");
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
