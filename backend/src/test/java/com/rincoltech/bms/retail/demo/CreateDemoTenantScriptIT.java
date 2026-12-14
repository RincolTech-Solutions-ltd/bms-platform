package com.rincoltech.bms.retail.demo;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.DatabaseMigrator;
import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.Container;

/**
 * Issue #1124: {@code deploy/sql/create-demo-tenant.sql}, run with psql as bms_owner as the runbook does, on a scratch
 * database with every migration. With no plan {@code business} of two branches it refuses and writes nothing; with one it
 * makes Demo Shop on that plan as a pilot (no trial end, no scheduled change); a second run changes nothing; a slug a
 * business not flagged holds is refused. No migration seeds the plan, so each test makes it as the operator's Plans page does.
 */
class CreateDemoTenantScriptIT extends IntegrationTest {

    static final Path SCRIPT = Path.of("../deploy/sql/create-demo-tenant.sql");

    String database;
    JdbcClient owner;

    @BeforeEach
    void migrate() {
        database = "create_demo_" + UUID.randomUUID().toString().replace("-", "");
        String url = TestDatabase.scratchDatabase(database);
        DatabaseMigrator.migrate(url, "bms_owner", TestDatabase.OWNER_PASSWORD);
        owner = JdbcClient.create(new DriverManagerDataSource(url, "bms_owner", TestDatabase.OWNER_PASSWORD));
    }

    @AfterEach
    void drop() {
        TestDatabase.dropScratchDatabase(database);
    }

    Container.ExecResult create(String slug) throws Exception {
        return TestDatabase.psql(database, SCRIPT, "slug=" + slug);
    }

    void savePlan(int maxBranches) {
        owner.sql(
                        "SELECT platform_save_plan('business', 'Business', NULL, ?, 20, NULL, ARRAY['retail'], true, 3, NULL)")
                .param(maxBranches)
                .query(Boolean.class)
                .single();
    }

    long count(String table) {
        return owner.sql("SELECT count(*) FROM " + table).query(Long.class).single();
    }

    Map<String, Long> counts() {
        return Map.of(
                "tenants", count("tenants"), "subscriptions", count("subscriptions"), "audit_log", count("audit_log"));
    }

    @Test
    void withoutAPlanBusinessOfTwoBranchesItRefusesAndWritesNothing() throws Exception {
        Map<String, Long> before = counts();
        Container.ExecResult none = create("demoshop");
        assertThat(none.getExitCode()).isNotZero();
        assertThat(none.getStdout()).contains("no active plan business");
        assertThat(counts()).isEqualTo(before);

        savePlan(1);
        Container.ExecResult tooSmall = create("demoshop");
        assertThat(tooSmall.getExitCode()).isNotZero();
        assertThat(tooSmall.getStderr()).contains("the demo business needs the plan business");
        assertThat(counts()).isEqualTo(before);
    }

    @Test
    void itMakesDemoShopOnPlanBusinessAsAPilotAndASecondRunChangesNothing() throws Exception {
        savePlan(5);
        Container.ExecResult first = create("demoshop");
        assertThat(first.getExitCode()).as(first.getStderr()).isZero();
        assertThat(first.getStdout()).contains("created demo tenant demoshop");

        Map<String, Object> row = owner.sql("""
                        SELECT t.is_demo, p.code, s.is_pilot, s.trial_ends_on IS NULL AS no_trial_end,
                               s.next_status_change_on IS NULL AS no_change
                          FROM tenants t JOIN plans p ON p.id = t.plan_id JOIN subscriptions s ON s.tenant_id = t.id
                         WHERE t.slug = 'demoshop'
                        """).query().singleRow();
        assertThat(row)
                .containsEntry("is_demo", true)
                .containsEntry("code", "business")
                .containsEntry("is_pilot", true)
                .containsEntry("no_trial_end", true)
                .containsEntry("no_change", true);
        assertThat(owner.sql("""
                        SELECT a.data -> 'after' ->> 'plan' FROM audit_log a JOIN tenants t ON t.id = a.tenant_id
                         WHERE t.slug = 'demoshop' AND a.action = 'core.tenant.created'
                        """).query(String.class).single()).isEqualTo("business");

        Map<String, Long> before = counts();
        Container.ExecResult second = create("demoshop");
        assertThat(second.getExitCode()).isZero();
        assertThat(second.getStdout()).contains("demo tenant demoshop already exists, nothing changed");
        assertThat(counts()).isEqualTo(before);
    }

    @Test
    void aSlugHeldByABusinessNotFlaggedIsRefused() throws Exception {
        savePlan(5);
        owner.sql("""
                        SELECT platform_create_tenant(gen_random_uuid(), 'demo', 'Test Lending Co (fabricated)', 'business',
                                                      'UGX', 'Africa/Kampala', ARRAY['retail'], gen_random_uuid(), 'HQ',
                                                      'Head Office', NULL)
                        """).query().singleRow();
        Map<String, Long> before = counts();

        Container.ExecResult taken = create("demo");
        assertThat(taken.getExitCode()).isNotZero();
        assertThat(taken.getStdout()).contains("is NOT the demo business");
        assertThat(counts()).isEqualTo(before);
        assertThat(owner.sql("SELECT is_demo FROM tenants WHERE slug = 'demo'")
                        .query(Boolean.class)
                        .single())
                .isFalse();
    }
}
