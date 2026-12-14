package com.rincoltech.bms.retail.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.tenancy.DemoLogin;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.retail.demo.internal.DemoShopSeeder;
import com.rincoltech.bms.testsupport.Api;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * The demo business of issue #1106 (ADR-163) on real PostgreSQL, the seed connected as bms_app: FR-DEMO-01 the reset gives
 * the same Demo Shop twice and refuses any other business, in the application and in the database; FR-DEMO-02 the shared
 * demo login works the shop and is refused staff, settings, password, two-step and sign out everywhere; FR-DEMO-03 nothing
 * is queued to send; FR-DEMO-04 the sign-in hint shows on the demo business only; FR-DEMO-06 nothing reaches another
 * business.
 */
class DemoTenantIT extends IntegrationTest {

    @Autowired
    DemoShopSeeder seeder;

    @Autowired
    DemoLogin login;

    @Autowired
    TestRestTemplate http;

    @Autowired
    Outbox outbox;

    @Autowired
    TransactionTemplate transactions;

    @Autowired
    JdbcClient jdbc;

    TestDatabase.Fixture demo;
    TestDatabase.Fixture other;
    UUID otherAdmin;
    JdbcClient owner;

    @BeforeEach
    void setUp() {
        owner = TestDatabase.owner();
        demo = TestDatabase.tenant("demo", false, true);
        owner.sql("UPDATE tenants SET is_demo = true WHERE id = ?")
                .param(demo.tenantId())
                .update();
        other = TestDatabase.tenant("not-demo", false, true);
        otherAdmin = Api.staff(other, Api.email("otherowner"), new Api.Role("tenant_admin", null));
    }

    /** Every table of this business with its row count, and the stock, sales and journal totals. */
    Map<String, Object> state(UUID tenantId) {
        Map<String, Object> out = new TreeMap<>();
        TestDatabase.rowCounts(tenantId).forEach((k, v) -> {
            if (!k.startsWith("sequence ") && isTenanted(k)) {
                out.put(k, v);
            }
        });
        out.put("stock", owner.sql("""
                        SELECT string_agg(b.code || ':' || p.code || '=' || s.qty::text, ',' ORDER BY b.code, p.code)
                          FROM retail_stock_balances s JOIN branches b ON b.id = s.branch_id
                          JOIN retail_products p ON p.id = s.product_id
                         WHERE s.tenant_id = ?
                        """).param(tenantId).query(String.class).single());
        out.put("journals", owner.sql("""
                        SELECT coalesce(sum(debit), 0) FROM journal_lines WHERE tenant_id = ?
                        """).param(tenantId).query(Long.class).single());
        return out;
    }

    private boolean isTenanted(String table) {
        return owner.sql("""
                        SELECT count(*) FROM information_schema.columns
                         WHERE table_schema = 'public' AND table_name = ? AND column_name = 'tenant_id'
                        """).param(table).query(Long.class).single() > 0;
    }

    @Test
    void frDemo01_resetTwiceGivesTheSameDemoShop() {
        DemoShopSeeder.Result first = seeder.reset(demo.slug());
        assertThat(first.importReport()).doesNotContain("failed");
        Map<String, Object> once = state(demo.tenantId());

        seeder.reset(demo.slug());
        Map<String, Object> twice = state(demo.tenantId());

        assertThat(twice).isEqualTo(once);
        assertThat(owner.sql("SELECT count(*) FROM retail_products WHERE tenant_id = ?")
                        .param(demo.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(12);
        assertThat(owner.sql(
                                "SELECT string_agg(code || ' ' || name, ', ' ORDER BY code) FROM branches WHERE tenant_id = ?")
                        .param(demo.tenantId())
                        .query(String.class)
                        .single())
                .isEqualTo("DS Demo Shop, ST Demo Store");
        assertThat(owner.sql("SELECT count(*) FROM users WHERE tenant_id = ?")
                        .param(demo.tenantId())
                        .query(Long.class)
                        .single())
                .as("one demo login, made again by each reset")
                .isEqualTo(1);
        // The stock is the Demo Shop's: bar soap at the shop and at the store.
        assertThat((String) twice.get("stock")).contains("DS:DS06=60.000").contains("ST:DS06=100.000");
    }

    @Test
    void frDemo01_resetRefusesABusinessThatIsNotTheDemo() {
        Map<String, Long> before = TestDatabase.rowCounts(other.tenantId());

        assertThatThrownBy(() -> seeder.reset(other.slug()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not the demo business");
        // The database refuses too, whatever the application asks.
        assertThatThrownBy(() -> TenantContext.callAs(
                        other.tenantId(),
                        () -> transactions.execute(s -> jdbc.sql("SELECT app_demo_reset_wipe()")
                                .query(Integer.class)
                                .single())))
                .rootCause()
                .hasMessageContaining("only the demo business is reset");

        assertThat(TestDatabase.rowCounts(other.tenantId())).isEqualTo(before);
    }

    @Test
    void frDemo06_aResetLeavesEveryOtherBusinessAsItWas() {
        Map<String, Long> before = TestDatabase.rowCounts(other.tenantId());
        seeder.reset(demo.slug());
        Map<String, Long> after = TestDatabase.rowCounts(other.tenantId());
        assertThat(tenanted(after)).isEqualTo(tenanted(before));
    }

    private Map<String, Long> tenanted(Map<String, Long> counts) {
        return counts.entrySet().stream()
                .filter(e -> !e.getKey().startsWith("sequence ") && isTenanted(e.getKey()))
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue, (a, b) -> a, TreeMap::new));
    }

    Api.Session signIn() {
        seeder.reset(demo.slug());
        Api api = Api.tenant(http, demo.slug());
        UUID id = owner.sql("SELECT id FROM users WHERE tenant_id = ?")
                .param(demo.tenantId())
                .query(UUID.class)
                .single();
        return api.signIn(id, login.email(), login.password().orElseThrow(), null);
    }

    @Test
    void frDemo02_theDemoLoginWorksTheShop() {
        Api api = Api.tenant(http, demo.slug());
        Api.Session session = signIn();

        ResponseEntity<JsonNode> me = api.get("/api/v1/me", session.accessToken());
        assertThat(me.getStatusCode()).isEqualTo(HttpStatus.OK);
        String permissions = me.getBody().toString();
        assertThat(permissions)
                .contains("retail.sale.create")
                .contains("retail.purchase.create")
                .contains("retail.stock.read")
                .contains("retail.cashbook.read")
                .doesNotContain("core.users.manage")
                .doesNotContain("core.settings.manage");
        assertThat(api.get("/api/v1/retail/products", session.accessToken()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }

    @Test
    void frDemo02_theDemoLoginIsRefusedStaffSettingsPasswordAndTwoStep() {
        Api api = Api.tenant(http, demo.slug());
        Api.Session session = signIn();
        String token = session.accessToken();

        List<ResponseEntity<JsonNode>> refused = List.of(
                api.post("/api/v1/users", Map.of("full_name", "Test Person", "email", Api.email("x")), token),
                api.call(
                        HttpMethod.PATCH,
                        "/api/v1/users/" + session.userId(),
                        Map.of("email", "new@example.test"),
                        token),
                api.call(HttpMethod.PATCH, "/api/v1/settings", Map.of("display_name", "Changed"), token),
                api.call(HttpMethod.PUT, "/api/v1/settings/sms", Map.of("enabled", true), token),
                api.post("/api/v1/auth/staff/password/forgot", Map.of("login", login.email()), null),
                api.post(
                        "/api/v1/auth/staff/password/reset",
                        Map.of("token", "x", "password", "Another-Pass-2026"),
                        null),
                api.post(
                        "/api/v1/auth/staff/mfa/enrol",
                        Map.of("password", login.password().orElseThrow()),
                        token),
                api.post("/api/v1/auth/staff/mfa/recovery-codes", Map.of(), token),
                api.post("/api/v1/auth/logout-everywhere", Map.of(), token));
        for (ResponseEntity<JsonNode> r : refused) {
            assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(r.getBody().get("code").asString()).isEqualTo("demo_restricted");
        }
        // The password is still the one the host set.
        assertThat(api.login(login.email(), login.password().orElseThrow()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }

    @Test
    void frDemo03_theDemoBusinessQueuesNothingToSend() {
        seeder.reset(demo.slug());
        boolean written = TenantContext.callAs(
                demo.tenantId(),
                () -> transactions.execute(s -> outbox.enqueue(new Outbox.Message(
                        Outbox.EMAIL,
                        "someone@example.test",
                        "onboarding.verify_email",
                        Map.of("reference", "AP-1", "link", "https://example.test/x"),
                        "demo-" + UUID.randomUUID(),
                        null,
                        null))));
        assertThat(written).isFalse();
        assertThat(owner.sql("SELECT count(*) FROM notification_outbox WHERE tenant_id = ?")
                        .param(demo.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
    }

    @Test
    void frDemo04_theSignInHintShowsOnTheDemoBusinessOnly() {
        JsonNode demoBrand =
                Api.tenant(http, demo.slug()).get("/api/v1/branding", null).getBody();
        assertThat(demoBrand.get("demo_business").asBoolean()).isTrue();
        assertThat(demoBrand.get("demo").get("email").asString()).isEqualTo(login.email());
        assertThat(demoBrand.get("demo").get("password").asString())
                .isEqualTo(login.password().orElseThrow());

        JsonNode otherBrand =
                Api.tenant(http, other.slug()).get("/api/v1/branding", null).getBody();
        assertThat(otherBrand.get("demo") == null || otherBrand.get("demo").isNull())
                .isTrue();
    }

    @Test
    void frDemo06_theDemoLoginReachesNoOtherBusiness() {
        Api.Session session = signIn();
        Api otherApi = Api.tenant(http, other.slug());
        assertThat(otherApi.get("/api/v1/me", session.accessToken()).getStatusCode())
                .isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(otherApi.get("/api/v1/retail/products", session.accessToken())
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(otherApi.login(login.email(), login.password().orElseThrow()).getStatusCode())
                .isNotEqualTo(HttpStatus.OK);
    }

    /** As an administrator of a client business, with the development principal headers (chapter 7 section 7.4.3). */
    private ResponseEntity<JsonNode> asOtherAdmin(HttpMethod method, String path, Object body) {
        org.springframework.http.HttpHeaders h = new org.springframework.http.HttpHeaders();
        h.add("X-Tenant", other.slug());
        h.add("X-Dev-User-Id", otherAdmin.toString());
        h.add("X-Dev-Permissions", "core.users.read,core.users.manage");
        h.add("X-Dev-Branch-Ids", "*");
        return http.exchange(path, method, new org.springframework.http.HttpEntity<>(body, h), JsonNode.class);
    }

    @Test
    void frDemo02_noOtherBusinessIsOfferedOrGivenTheDemoRole() {
        ResponseEntity<JsonNode> roles = asOtherAdmin(HttpMethod.GET, "/api/v1/roles", null);
        assertThat(roles.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(roles.getBody().toString()).contains("retail_sales").doesNotContain("demo_shop");

        ResponseEntity<JsonNode> given = asOtherAdmin(
                HttpMethod.PUT, "/api/v1/users/" + otherAdmin + "/roles", List.of(Map.of("role_key", "demo_shop")));
        assertThat(given.getStatusCode()).as("%s", given.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(given.getBody().toString()).contains("unknown_role");
    }
}
