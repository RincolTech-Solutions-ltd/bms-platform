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

    @Autowired
    com.rincoltech.bms.retail.imports.RetailExports exports;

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
        // A client business with stock, and one whose removal is under way (V102's bms_erasing path, which V168
        // extends).
        new com.rincoltech.bms.retail.RetailTestSupport(http, other).product("TP-001", 4_000, 5_000);
        TestDatabase.Fixture closing = TestDatabase.tenant("closing", false, true);
        UUID closingOwner = Api.staff(closing, Api.email("closingowner"), new Api.Role("tenant_admin", null));
        UUID operator = Api.platformUser(Api.email("operator"));
        owner.sql("""
                        INSERT INTO tenant_closures (id, tenant_id, status, requested_by, remove_after,
                                                     removed_by_platform_user_id)
                        VALUES (gen_random_uuid(), ?, 'removing', ?, current_date, ?)
                        """).params(closing.tenantId(), closingOwner, operator).update();
        Map<String, String> otherBefore = contents(other.tenantId());
        Map<String, String> closingBefore = contents(closing.tenantId());

        seeder.reset(demo.slug());

        assertThat(contents(other.tenantId())).isEqualTo(otherBefore);
        assertThat(contents(closing.tenantId())).isEqualTo(closingBefore);
    }

    /** A checksum of every row of every table of this business, by table: what a reset of another must never change. */
    private Map<String, String> contents(UUID tenantId) {
        Map<String, String> out = new TreeMap<>();
        for (String table : owner.sql("""
                        SELECT table_name FROM information_schema.columns
                         WHERE table_schema = 'public' AND column_name = 'tenant_id'
                           AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public')
                         ORDER BY 1
                        """).query(String.class).list()) {
            out.put(
                    table,
                    owner.sql("SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) FROM \"" + table
                                    + "\" x WHERE tenant_id = ?")
                            .param(tenantId)
                            .query(String.class)
                            .single());
        }
        return out;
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
        h.add("If-Match", String.valueOf(Api.userVersion(otherAdmin)));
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

    @Test
    void frDemo05_aResetKeepsThePlatformsAiLedgersAndTheDemoLogin() {
        seeder.reset(demo.slug());
        UUID loginId = owner.sql("SELECT id FROM users WHERE tenant_id = ?")
                .param(demo.tenantId())
                .query(UUID.class)
                .single();
        owner.sql("""
                        INSERT INTO help_ask_spend (id, tenant_id, provider, model, reserved_at, settled_at, cost_micro,
                                                    cost_currency)
                        VALUES (gen_random_uuid(), ?, 'gemini', 'test-model', now(), now(), 1234, 'USD')
                        """).param(demo.tenantId()).update();
        owner.sql(
                        "INSERT INTO help_ask_tickets (id, tenant_id, user_id, at, kind) VALUES (gen_random_uuid(), ?, ?, now(), 'provider')")
                .params(demo.tenantId(), loginId)
                .update();
        owner.sql("""
                        INSERT INTO ai_calls (id, tenant_id, finished_at, purpose, user_id, model, request_hash, outcome,
                                              tokens_counted, cost_counted_micro)
                        VALUES (gen_random_uuid(), ?, now(), 'question', ?, 'test-model', repeat('a', 64), 'ok', 50, 99)
                        """).params(demo.tenantId(), loginId).update();
        Map<String, String> ledgers = new TreeMap<>(contents(demo.tenantId()));
        ledgers.keySet().retainAll(List.of("ai_calls", "help_ask_spend", "help_ask_tickets"));

        seeder.reset(demo.slug());

        Map<String, String> after = new TreeMap<>(contents(demo.tenantId()));
        after.keySet().retainAll(List.of("ai_calls", "help_ask_spend", "help_ask_tickets"));
        assertThat(after).isEqualTo(ledgers).hasSize(3);
        assertThat(owner.sql("SELECT id FROM users WHERE tenant_id = ? AND status = 'active'")
                        .param(demo.tenantId())
                        .query(UUID.class)
                        .single())
                .as("the same login, made again in place")
                .isEqualTo(loginId);
    }

    @Test
    void frDemo01_aResetPutsTheSharedLoginBackAsSeeded() {
        seeder.reset(demo.slug());
        UUID loginId = owner.sql("SELECT id FROM users WHERE tenant_id = ?")
                .param(demo.tenantId())
                .query(UUID.class)
                .single();
        owner.sql("""
                        UPDATE users SET preferences = '{"tours": {"x": "dismissed"}}'::jsonb, step_up_failed_count = 4,
                               step_up_locked_until = now() + interval '1 hour', failed_login_count = 3
                         WHERE id = ?
                        """).param(loginId).update();

        seeder.reset(demo.slug());

        Map<String, Object> row = owner.sql("""
                        SELECT preferences::text AS preferences, step_up_failed_count, step_up_locked_until,
                               failed_login_count, locked_until, mfa_enabled, status
                          FROM users WHERE id = ?
                        """).param(loginId).query().singleRow();
        assertThat(row.get("preferences")).isEqualTo("{}");
        assertThat(((Number) row.get("step_up_failed_count")).intValue()).isZero();
        assertThat(row.get("step_up_locked_until")).isNull();
        assertThat(((Number) row.get("failed_login_count")).intValue()).isZero();
        assertThat(row.get("locked_until")).isNull();
        assertThat(row.get("mfa_enabled")).isEqualTo(false);
        assertThat(row.get("status")).isEqualTo("active");
    }

    /** A request sent with this exact path, never encoded again: what a client could send byte for byte. */
    private ResponseEntity<JsonNode> raw(HttpMethod method, String path, Object body, String token) {
        org.springframework.http.HttpHeaders h = new org.springframework.http.HttpHeaders();
        h.add("X-Tenant", demo.slug());
        h.setBearerAuth(token);
        h.setContentType(org.springframework.http.MediaType.APPLICATION_JSON);
        java.net.URI uri = java.net.URI.create(http.getRootUri() + path);
        return http.exchange(new org.springframework.http.RequestEntity<>(body, h, method, uri), JsonNode.class);
    }

    @Test
    void frDemo02_anEncodedOrParameterisedPathMeetsTheSameRule() {
        Api.Session session = signIn();
        String token = session.accessToken();
        List<String> paths = List.of(
                "/api/v1/auth/staff;x/mfa/enrol",
                "/api/v1/auth/staff/mfa/%65nrol",
                "/api/v1/auth/staff/mfa/enrol;x",
                "/api/v1/auth/logout-everywher%65",
                "/api/v1/auth;x/logout-everywhere");
        for (String path : paths) {
            ResponseEntity<JsonNode> r = raw(
                    HttpMethod.POST, path, Map.of("password", login.password().orElseThrow()), token);
            // Each reaches its handler (Spring matches decoded segments without their ;params), and is refused there.
            assertThat(r.getStatusCode()).as("%s: %s", path, r.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(r.getBody().get("code").asString()).as(path).isEqualTo("demo_restricted");
        }
        // And nothing changed: no second factor began and the session still works.
        assertThat(owner.sql("""
                        SELECT count(*) FROM user_credentials
                         WHERE tenant_id = ? AND (totp_pending_secret_enc IS NOT NULL OR totp_secret_enc IS NOT NULL)
                        """).param(demo.tenantId()).query(Long.class).single())
                .isZero();
        assertThat(Api.tenant(http, demo.slug()).get("/api/v1/me", token).getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }

    @Test
    void frDemo02_uploadsAndFeedbackAreRefused() {
        Api.Session session = signIn();
        org.springframework.util.LinkedMultiValueMap<String, Object> form =
                new org.springframework.util.LinkedMultiValueMap<>();
        form.add("message", "Test feedback");
        form.add("kind", "idea");
        org.springframework.http.HttpHeaders h = new org.springframework.http.HttpHeaders();
        h.add("X-Tenant", demo.slug());
        h.setBearerAuth(session.accessToken());
        h.setContentType(org.springframework.http.MediaType.MULTIPART_FORM_DATA);
        for (String path : List.of("/api/v1/feedback", "/api/v1/retail/expenses/receipt-photos")) {
            ResponseEntity<JsonNode> r = http.exchange(
                    path, HttpMethod.POST, new org.springframework.http.HttpEntity<>(form, h), JsonNode.class);
            assertThat(r.getStatusCode()).as("%s: %s", path, r.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(r.getBody().get("code").asString()).isEqualTo("demo_restricted");
        }
    }

    @Test
    void frDemo02_wrongPasswordsNeverLockTheSharedLogin() {
        seeder.reset(demo.slug());
        Api api = Api.tenant(http, demo.slug());
        for (int i = 0; i < 8; i++) {
            assertThat(api.login(login.email(), "Not-The-Password-" + i).getStatusCode())
                    .isNotEqualTo(HttpStatus.OK);
        }
        assertThat(api.login(login.email(), login.password().orElseThrow()).getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }

    @Test
    void frDemo01_oneResetRunsAtATime() throws Exception {
        try (java.sql.Connection held = TestDatabase.ownerDataSource().getConnection();
                java.sql.Statement st = held.createStatement()) {
            st.execute("SELECT pg_advisory_lock(1106000001)");
            assertThatThrownBy(() -> seeder.reset(demo.slug()))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("another reset-demo is running");
            st.execute("SELECT pg_advisory_unlock(1106000001)");
        }
        assertThat(seeder.reset(demo.slug()).render()).contains("Demo Shop seeded");
    }

    @Test
    void frDemo06_theRetailExportsPortRefusesALiveBusiness() {
        assertThatThrownBy(() -> exports.importExport(other.slug(), java.nio.file.Path.of("."), null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("not the demo business");
    }

    /** The outbox's own function, as bms_app bound to the business, past JdbcOutbox: what the V168 trigger must catch. */
    private boolean enqueueDirect(UUID tenantId) {
        return TenantContext.callAs(
                tenantId,
                () -> transactions.execute(s -> jdbc.sql(
                                "SELECT notification_outbox_enqueue(?, 'email', 'someone@example.test', 'onboarding.verify_email',"
                                        + " CAST(? AS jsonb), ?, NULL, NULL, now(), 'transactional', NULL, NULL, NULL)")
                        .params(
                                UUID.randomUUID(),
                                "{\"reference\": \"AP-1\", \"link\": \"https://example.test/x\"}",
                                "demo-direct-" + UUID.randomUUID())
                        .query(Boolean.class)
                        .single()));
    }

    @Test
    void frDemo03_theDatabaseDropsADemoOutboxRowWhateverWritesIt() {
        assertThat(enqueueDirect(demo.tenantId()))
                .as("dropped, answered as a duplicate")
                .isFalse();
        assertThat(owner.sql("SELECT count(*) FROM notification_outbox WHERE tenant_id = ?")
                        .param(demo.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
        assertThat(enqueueDirect(other.tenantId()))
                .as("another business still queues its row")
                .isTrue();
        assertThat(owner.sql("SELECT count(*) FROM notification_outbox WHERE tenant_id = ?")
                        .param(other.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        assertThat(owner.sql("SELECT has_function_privilege('bms_app', 'demo_outbox_quiet()', 'EXECUTE')")
                        .query(Boolean.class)
                        .single())
                .as("the trigger fires without bms_app holding EXECUTE")
                .isFalse();
    }

    @Autowired
    @org.springframework.beans.factory.annotation.Qualifier("requestMappingHandlerMapping")
    org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping mapping;

    /**
     * The demo refuses an upload by what its handler consumes (DemoGuard.uploads), so every handler that reads a file, a
     * part or a raw body must declare a multipart or octet-stream {@code consumes}.
     */
    @Test
    void frDemo02_everyHandlerThatTakesAFileDeclaresWhatItConsumes() {
        List<String> undeclared = new java.util.ArrayList<>();
        mapping.getHandlerMethods().forEach((info, method) -> {
            if (!method.getBeanType().getPackageName().startsWith("com.rincoltech.bms")) {
                return;
            }
            boolean takesFile = java.util.Arrays.stream(method.getMethodParameters())
                    .anyMatch(p -> {
                        Class<?> type = p.getParameterType();
                        return org.springframework.web.multipart.MultipartFile.class.isAssignableFrom(type)
                                || java.io.InputStream.class.isAssignableFrom(type)
                                || p.hasParameterAnnotation(org.springframework.web.bind.annotation.RequestPart.class)
                                || (p.hasParameterAnnotation(org.springframework.web.bind.annotation.RequestBody.class)
                                        && (type == byte[].class
                                                || org.springframework.core.io.Resource.class.isAssignableFrom(type)));
                    });
            if (takesFile && !com.rincoltech.bms.core.identity.internal.DemoGuardProbe.uploads(method)) {
                undeclared.add(method.toString());
            }
        });
        assertThat(undeclared).isEmpty();
    }
}
