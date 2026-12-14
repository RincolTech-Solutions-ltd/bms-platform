package com.rincoltech.bms.retail.stock;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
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
 * Issue #1069 (ADR-157): on Count stock the owner, and anyone given retail.stocktake.see_expected, sees what the app holds
 * beside each item; everyone else counts blind and meets the app's number only on Review the difference. The app's number
 * comes from GET /retail/stocktakes/expected, refused to a counter without the permission or outside their branches, so no
 * quantity leaks to a blind count. A line kept at the app's number is left out of the count; a line taken from the count
 * keeps the existing trail: who counted, the old and new quantity and the difference. Fabricated data.
 */
class RetailStocktakeExpectedIT extends IntegrationTest {

    static final String SEE = "retail.stocktake.see_expected";
    /** The owner's column for the count: the retail admin permissions and the new one. */
    static final String HOLDER = ADMIN + "," + SEE;
    /** A storekeeper's count: may count and save, may not see the app's number while counting. */
    static final String BLIND = "retail.stock.read,retail.stocktake.commit";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID hq;
    UUID soap;
    UUID salt;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-see-expected", false, true);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        soap = api.product("SE-1", 1_000, 1_500);
        salt = api.product("SE-2", 500, 800);
        api.stockUp(hq, soap, "12");
        api.stockUp(hq, salt, "5");
    }

    ResponseEntity<JsonNode> expected(String permissions, String scope, UUID branch) {
        return api.call(HttpMethod.GET, "/stocktakes/expected?branch_id=" + branch, null, permissions, scope, Map.of());
    }

    String qtyOf(JsonNode lines, UUID product) {
        return lines.valueStream()
                .filter(n -> n.get("product_id").asString().equals(product.toString()))
                .map(n -> n.get("expected_qty").asString())
                .findFirst()
                .orElse(null);
    }

    BigDecimal stockAt(UUID product) {
        return TestDatabase.owner()
                .sql("SELECT coalesce(sum(qty), 0) FROM retail_stock_balances WHERE branch_id = ? AND product_id = ?")
                .params(hq, product)
                .query(BigDecimal.class)
                .single();
    }

    @Test
    void theOwnerSeesWhatTheAppHoldsAtTheBranch() {
        ResponseEntity<JsonNode> r = expected(HOLDER, "*", hq);

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(qtyOf(r.getBody(), soap)).isEqualTo("12.000");
        assertThat(qtyOf(r.getBody(), salt)).isEqualTo("5.000");
    }

    @Test
    void aCounterWithoutThePermissionGetsNoQuantity() {
        ResponseEntity<JsonNode> r = expected(BLIND, "*", hq);

        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(String.valueOf(r.getBody())).doesNotContain("12.000").doesNotContain("expected_qty");
        // The administrator's other permissions do not stand in for it.
        assertThat(expected(ADMIN, "*", hq).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void aHolderAtAnotherBranchGetsNoQuantityHere() {
        ResponseEntity<JsonNode> r = expected(HOLDER, t.secondBranch().toString(), hq);

        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(String.valueOf(r.getBody())).doesNotContain("12.000").doesNotContain("expected_qty");
    }

    @Test
    void theOwnerManagerAndSupervisorRolesHoldItAndSalesDoNot() {
        // V164 gave it to the owner; V165 to the branch manager and the supervisor (owner requirements, ADR-158).
        assertThat(TestDatabase.owner()
                        .sql("SELECT role_key FROM role_permissions WHERE permission_key = ? ORDER BY role_key")
                        .param(SEE)
                        .query(String.class)
                        .list())
                // V168: and the demo business's shared login (demo_shop, issue #1106).
                .containsExactly("branch_manager", "demo_shop", "retail_supervisor", "tenant_admin");
        assertThat(TestDatabase.owner()
                        .sql("SELECT is_money_moving FROM permissions WHERE key = ?")
                        .param(SEE)
                        .query(Boolean.class)
                        .single())
                .isFalse();
    }

    @Test
    void aLineKeptAtTheAppNumberIsLeftOutAndATakenCountKeepsItsTrail() {
        // The owner counted 10 soap and 4 salt; soap is taken from the count, salt kept at the app's number, so the
        // sheet sends soap alone.
        ResponseEntity<JsonNode> created = api.post(
                "/stocktakes",
                Map.of("branch_id", hq, "lines", List.of(Map.of("product_id", soap, "counted_qty", "10"))),
                HOLDER);
        assertThat(created.getStatusCode()).as("%s", created.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID id = RetailTestSupport.id(created);
        ResponseEntity<JsonNode> committed = api.post("/stocktakes/" + id + "/commit", Map.of(), HOLDER);
        assertThat(committed.getStatusCode()).as("%s", committed.getBody()).isEqualTo(HttpStatus.OK);

        assertThat(stockAt(soap)).isEqualByComparingTo("10");
        assertThat(stockAt(salt)).isEqualByComparingTo("5");
        JsonNode body = committed.getBody();
        assertThat(body.get("created_by").asString()).isEqualTo(api.userId().toString());
        assertThat(body.get("lines")).hasSize(1);
        JsonNode line = body.get("lines").get(0);
        assertThat(line.get("product_id").asString()).isEqualTo(soap.toString());
        assertThat(line.get("expected_qty").asString()).isEqualTo("12.000");
        assertThat(line.get("counted_qty").asString()).isEqualTo("10.000");
        assertThat(line.get("committed_variance_qty").asString()).isEqualTo("-2.000");
        assertThat(TestDatabase.owner()
                        .sql(
                                "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'retail.stocktake.committed'"
                                        + " AND entity_id = ?")
                        .params(t.tenantId(), id)
                        .query(Long.class)
                        .single())
                .isEqualTo(1L);
    }
}
