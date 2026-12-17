package com.rincoltech.bms.retail.stock;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.Api.Role;
import com.rincoltech.bms.testsupport.Api.Session;
import java.util.Map;
import java.util.UUID;
import java.util.stream.StreamSupport;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * A new business names its shop first (issue #1153 slice 3, ADR-182) on a plan with room for one branch: the add is
 * refused with plan_limit_reached, so the app renames the head office into the shop through PATCH /branches/{id},
 * keeping it the head office and keeping it stocking and selling. The rename needs core.branches.manage and the
 * branch's version, and another business never finds the branch. Names are fabricated.
 */
class ShopFirstRenameIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport retail;
    Api api;
    Session admin;
    UUID product;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("shop-first", false, true);
        retail = new RetailTestSupport(http, t);
        api = Api.tenant(http, t.slug());
        String email = Api.email("admin");
        admin = api.signIn(Api.staff(t, email, new Role("tenant_admin", null)), email, Api.PASSWORD, null);
        product = retail.product("SHOP-FIRST-SOAP", 1_000, 1_500);
        // As activation makes it: the head office is the only open branch, on a plan with room for one.
        TestDatabase.owner()
                .sql("UPDATE branches SET status = 'inactive', closed_at = now() WHERE id = ?")
                .params(t.secondBranch())
                .update();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO plans (id, code, name, max_branches, max_staff_users, max_active_members,
                                           allowed_modules)
                        VALUES (?, ?, 'Test One Branch Plan', 1, 10, 0, '{retail}')
                        """)
                .params(UUID.randomUUID(), "one-" + t.slug())
                .update();
        TestDatabase.owner()
                .sql("UPDATE tenants SET plan_id = (SELECT id FROM plans WHERE code = ?) WHERE id = ?")
                .params("one-" + t.slug(), t.tenantId())
                .update();
    }

    String etag(Session who) {
        return api.get("/api/v1/branches/" + t.headOffice(), who.accessToken())
                .getHeaders()
                .getETag();
    }

    ResponseEntity<JsonNode> rename(Api on, Session who, String ifMatch) {
        return on.call(
                HttpMethod.PATCH,
                "/api/v1/branches/" + t.headOffice(),
                Map.of(
                        "name",
                        "Test Shop Kawempe",
                        "location",
                        "Test Market",
                        "stocks_goods",
                        true,
                        "sells_goods",
                        true),
                who.accessToken(),
                Map.of("If-Match", ifMatch));
    }

    String headOfficeName() {
        return TestDatabase.owner()
                .sql("SELECT name FROM branches WHERE id = ?")
                .params(t.headOffice())
                .query(String.class)
                .single();
    }

    long audits(String action) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = ? AND entity_id = ?")
                .params(t.tenantId(), action, t.headOffice())
                .query(Long.class)
                .single();
    }

    /** The add is refused by the plan; the head office then becomes the shop, still the head office, and sells. */
    @Test
    void aFullPlanRenamesTheHeadOfficeIntoTheShop() {
        ResponseEntity<JsonNode> add = api.post(
                "/api/v1/branches",
                Map.of("name", "Test Shop Kawempe", "sells_goods", true, "stocks_goods", true),
                admin.accessToken());
        assertThat(add.getStatusCode()).as("%s", add.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(add.getBody().get("code").asString()).isEqualTo("plan_limit_reached");

        ResponseEntity<JsonNode> renamed = rename(api, admin, etag(admin));
        assertThat(renamed.getStatusCode()).as("%s", renamed.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode body = renamed.getBody();
        assertThat(body.get("name").asString()).isEqualTo("Test Shop Kawempe");
        assertThat(body.get("location").asString()).isEqualTo("Test Market");
        assertThat(body.get("code").asString()).isEqualTo("HQ");
        assertThat(body.get("is_head_office").asBoolean()).isTrue();
        assertThat(body.get("stocks_goods").asBoolean()).isTrue();
        assertThat(body.get("sells_goods").asBoolean()).isTrue();
        assertThat(audits("core.branch.updated")).isEqualTo(1);

        JsonNode me = api.get("/api/v1/me", admin.accessToken()).getBody();
        assertThat(StreamSupport.stream(me.get("branches").spliterator(), false)
                        .filter(b ->
                                b.get("id").asString().equals(t.headOffice().toString()))
                        .map(b -> b.get("name").asString())
                        .toList())
                .containsExactly("Test Shop Kawempe");

        retail.stockUp(t.headOffice(), product, "5");
        ResponseEntity<JsonNode> sale = retail.sell(t.headOffice(), "cash", product, "1");
        assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    /** A stale version is refused and nothing changes. */
    @Test
    void aStaleVersionIsRefused() {
        ResponseEntity<JsonNode> stale = rename(api, admin, "\"99\"");
        assertThat(stale.getBody().get("code").asString()).isEqualTo("version_conflict");
        assertThat(headOfficeName()).isEqualTo("Head Office");
    }

    /** Only core.branches.manage renames a branch. */
    @Test
    void onlyABranchManagerRenames() {
        String email = Api.email("auditor");
        Session auditor = api.signIn(Api.staff(t, email, new Role("auditor", null)), email, Api.PASSWORD, null);
        ResponseEntity<JsonNode> r = rename(api, auditor, etag(admin));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(headOfficeName()).isEqualTo("Head Office");
        assertThat(audits("core.branch.updated")).isZero();
    }

    /** Another business's administrator never finds this head office: 404, and nothing changes. */
    @Test
    void anotherBusinessNeverRenamesIt() {
        TestDatabase.Fixture other = TestDatabase.tenant("shop-first-other", false, true);
        Api otherApi = Api.tenant(http, other.slug());
        String email = Api.email("other-admin");
        Session otherAdmin =
                otherApi.signIn(Api.staff(other, email, new Role("tenant_admin", null)), email, Api.PASSWORD, null);
        ResponseEntity<JsonNode> r = rename(otherApi, otherAdmin, etag(admin));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(headOfficeName()).isEqualTo("Head Office");
    }
}
