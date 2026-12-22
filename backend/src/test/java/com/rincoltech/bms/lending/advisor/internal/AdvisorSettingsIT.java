package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ai.AiNotice;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.lending.advisor.internal.AdvisorApi.SettingsView;
import com.rincoltech.bms.testsupport.Api;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/** The assistant's switch and daily caps for a lending business (issue #226, ADR-037): who may change them, and after which notice. */
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=3",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=lending-settings-test-model",
            "bms.ai.platform-daily-tokens=1000000",
            "bms.ai.platform-daily-cost-micro=100000000",
            "bms.ai.tenant-daily-tokens=500000",
            "bms.ai.tenant-daily-cost-micro=50000000"
        })
class AdvisorSettingsIT extends IntegrationTest {

    static final TestDatabase.Fixture OFF = TestDatabase.tenant("brief-off", true);
    static final AiNotice NOTICE = AiNotice.forModules(true, false);

    @DynamicPropertySource
    static void allowList(DynamicPropertyRegistry registry) {
        registry.add("bms.ai.enabled-tenants", () -> OFF.tenantId().toString());
    }

    @Autowired
    AdvisorSettingsService settings;

    @Autowired
    TestRestTemplate http;

    UUID staff;

    @BeforeEach
    void ready() {
        staff = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, phone_e164, status) VALUES (?, ?,"
                        + " 'staff', 'Brief Staff Qx', '+256700000091', 'active') ON CONFLICT DO NOTHING")
                .params(staff, OFF.tenantId())
                .update();
        admin();
    }

    @AfterEach
    void signOut() {
        CurrentPrincipal.clear();
    }

    void admin() {
        CurrentPrincipal.set(Principal.uniform(
                staff, "staff", Set.of("core.settings.manage", "lending.advisor.configure"), true, Set.of()));
    }

    @Test
    void theSwitchNeedsTheAllowListTheAcknowledgementAndTheRightPermission() {
        // Not on the platform list: refused with advisor_not_available, whatever is acknowledged.
        TestDatabase.Fixture other = TestDatabase.tenant("brief-other", true);
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, phone_e164, status) VALUES (?, ?, 'staff',"
                        + " 'Brief Staff Qx', '+256700000091', 'active') ON CONFLICT DO NOTHING")
                .params(staff, other.tenantId())
                .update();
        SettingsView before = TenantContext.callAs(other.tenantId(), settings::view);
        assertThat(before.allowed()).isFalse();
        assertThat(before.enabled()).isFalse();
        assertThatThrownBy(() -> TenantContext.callAs(
                        other.tenantId(),
                        () -> settings.update(
                                String.valueOf(before.version()),
                                new AdvisorSettingsService.Change(true, NOTICE.version(), null, null))))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo("advisor_not_available"));

        SettingsView off = TenantContext.callAs(OFF.tenantId(), settings::view);
        assertThat(off.allowed()).isTrue();
        assertThat(off.acknowledgement().text()).isEqualTo(NOTICE.text()).contains("outside Uganda");

        // No acknowledgement, or the wrong text version: refused, still off.
        assertThatThrownBy(() -> TenantContext.callAs(
                        OFF.tenantId(),
                        () -> settings.update(
                                String.valueOf(off.version()),
                                new AdvisorSettingsService.Change(true, null, null, null))))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo("acknowledgement_required"));
        assertThatThrownBy(() -> TenantContext.callAs(
                        OFF.tenantId(),
                        () -> settings.update(
                                String.valueOf(off.version()),
                                new AdvisorSettingsService.Change(true, "old-text", null, null))))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo("acknowledgement_required"));

        // Without core.settings.manage the switch is refused (the caps alone need only configure).
        CurrentPrincipal.set(Principal.uniform(staff, "staff", Set.of("lending.advisor.configure"), true, Set.of()));
        assertThatThrownBy(() -> TenantContext.callAs(
                        OFF.tenantId(),
                        () -> settings.update(
                                String.valueOf(off.version()),
                                new AdvisorSettingsService.Change(true, NOTICE.version(), null, null))))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo("permission_denied"));

        // A stale version is a conflict.
        admin();
        assertThatThrownBy(() -> TenantContext.callAs(
                        OFF.tenantId(),
                        () -> settings.update(
                                String.valueOf(off.version() + 7),
                                new AdvisorSettingsService.Change(true, NOTICE.version(), null, null))))
                .isInstanceOfSatisfying(
                        ApiException.class, e -> assertThat(e.code()).isEqualTo("version_conflict"));

        // Acknowledged: on, with who and when and which text (the version and a digest of the wording).
        SettingsView on = TenantContext.callAs(
                OFF.tenantId(),
                () -> settings.update(
                        String.valueOf(off.version()),
                        new AdvisorSettingsService.Change(true, NOTICE.version(), 1000L, null)));
        assertThat(on.enabled()).isTrue();
        assertThat(on.acknowledgedBy()).isEqualTo(staff);
        assertThat(on.acknowledgedAt()).isNotNull();
        assertThat(on.acknowledgedTextVersion()).isEqualTo(NOTICE.acceptedAs()).startsWith("assistant-2-lending+");
        assertThat(on.dailyTokenCap()).isEqualTo(1000L);

        // A cap above the platform's ceiling is refused; off again keeps the record.
        assertThatThrownBy(() -> TenantContext.callAs(
                        OFF.tenantId(),
                        () -> settings.update(
                                String.valueOf(on.version()),
                                new AdvisorSettingsService.Change(null, null, 2_000_000L, null))))
                .isInstanceOf(ApiException.class);
        SettingsView disabled = TenantContext.callAs(
                OFF.tenantId(),
                () -> settings.update(
                        String.valueOf(on.version()), new AdvisorSettingsService.Change(false, null, null, null)));
        assertThat(disabled.enabled()).isFalse();
        assertThat(disabled.acknowledgedBy()).isEqualTo(staff);
    }

    Map<String, String> dev(String permissions, String branchIds) {
        return Map.of(
                "X-Dev-User-Id", staff.toString(), "X-Dev-Permissions", permissions, "X-Dev-Branch-Ids", branchIds);
    }

    @Test
    void theSettingsRoutesOverHttpNeedIfMatchAndTheRightPermissions() {
        Api api = Api.tenant(http, OFF.slug());
        String configure = "lending.advisor.configure";
        ResponseEntity<JsonNode> read =
                api.call(HttpMethod.GET, "/api/v1/lending/advisor/settings", null, null, dev(configure, "*"));
        assertThat(read.getStatusCode()).isEqualTo(HttpStatus.OK);
        String etag = read.getHeaders().getETag();
        assertThat(etag).isNotNull();
        assertThat(read.getBody().get("enabled").asBoolean()).isFalse();
        assertThat(read.getBody().get("allowed").asBoolean()).isTrue();

        // Without lending.advisor.configure: 403 on the route.
        assertThat(api.call(
                                HttpMethod.GET,
                                "/api/v1/lending/advisor/settings",
                                null,
                                null,
                                dev("lending.advisor.use", "*"))
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        // With configure but without core.settings.manage the caps may change and the switch may not.
        Map<String, Object> switchOn = Map.of("enabled", true, "acknowledged_text_version", NOTICE.version());
        ResponseEntity<JsonNode> denied = api.call(
                HttpMethod.PUT,
                "/api/v1/lending/advisor/settings",
                switchOn,
                null,
                withIfMatch(dev(configure, "*"), etag));
        assertThat(denied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(denied.getBody().get("code").asString()).isEqualTo("permission_denied");

        // No If-Match: 428. A stale one: 409. The version read: 200 with the next version as the ETag.
        Map<String, Object> caps = Map.of("daily_token_cap", 4000);
        assertThat(api.call(HttpMethod.PUT, "/api/v1/lending/advisor/settings", caps, null, dev(configure, "*"))
                        .getStatusCode())
                .isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
        assertThat(api.call(
                                HttpMethod.PUT,
                                "/api/v1/lending/advisor/settings",
                                caps,
                                null,
                                withIfMatch(dev(configure, "*"), "\"999\""))
                        .getStatusCode())
                .isEqualTo(HttpStatus.CONFLICT);
        ResponseEntity<JsonNode> saved = api.call(
                HttpMethod.PUT, "/api/v1/lending/advisor/settings", caps, null, withIfMatch(dev(configure, "*"), etag));
        assertThat(saved.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(saved.getBody().get("daily_token_cap").asLong()).isEqualTo(4000L);
        assertThat(saved.getHeaders().getETag()).isNotEqualTo(etag);
    }

    static Map<String, String> withIfMatch(Map<String, String> headers, String ifMatch) {
        Map<String, String> all = new java.util.HashMap<>(headers);
        all.put("If-Match", ifMatch);
        return all;
    }
}
