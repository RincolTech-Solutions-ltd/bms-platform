package com.rincoltech.bms.retail.catalogue;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.DatabaseMigrator;
import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * Issue #1789: V207 marks the price lists that a customer or a group has, and those the audit log says one had before, and no other.
 * It is replayed on a scratch database migrated to the migration before it, with fabricated rows.
 */
class RetailSpecialListsMigrationIT extends IntegrationTest {

    static final String PLAN = "00000000-0000-4000-8000-000000000001";

    JdbcClient owner;
    final UUID tenant = UUID.randomUUID();

    UUID list(String name) {
        UUID id = UUID.randomUUID();
        owner.sql("INSERT INTO retail_price_lists (id, tenant_id, name, currency) VALUES (?, ?, ?, 'UGX')")
                .params(id, tenant, name)
                .update();
        return id;
    }

    void audited(String entity, String before, String after) {
        owner.sql("INSERT INTO audit_log (id, tenant_id, actor_kind, action, entity_type, entity_id, data)"
                        + " VALUES (gen_random_uuid(), ?, 'staff', 'test.changed', ?, gen_random_uuid(),"
                        + " jsonb_build_object('before', ?::jsonb, 'after', ?::jsonb))")
                .params(tenant, entity, before, after)
                .update();
    }

    static String named(UUID list) {
        return "{\"price_list_id\": \"" + list + "\"}";
    }

    @Test
    void theListsGivenNowOrBeforeAreMarkedAndNoOther() {
        String url = TestDatabase.scratchDatabase(
                "special_lists_replay_" + UUID.randomUUID().toString().replace("-", ""));
        owner = JdbcClient.create(new DriverManagerDataSource(url, "bms_owner", TestDatabase.OWNER_PASSWORD));
        DatabaseMigrator.configure(url, "bms_owner", TestDatabase.OWNER_PASSWORD)
                .target("206")
                .load()
                .migrate();
        owner.sql("INSERT INTO tenants (id, slug, name, plan_id) VALUES (?, 'lists-1789', 'Test Shop Lists', '" + PLAN
                        + "')")
                .param(tenant)
                .update();
        UUID customers = list("Test Customer");
        UUID groups = list("Test Group");
        UUID was = list("Test Was Before");
        UUID became = list("Test Became");
        list("Test Never Given");
        UUID elsewhere = list("Test Named Elsewhere");
        owner.sql("INSERT INTO retail_customers (id, tenant_id, name, price_list_id) VALUES (?, ?, 'Test Buyer', ?)")
                .params(UUID.randomUUID(), tenant, customers)
                .update();
        owner.sql("INSERT INTO retail_customer_groups (id, tenant_id, name, price_list_id, active)"
                        + " VALUES (?, ?, 'Test Group', ?, false)")
                .params(UUID.randomUUID(), tenant, groups)
                .update();
        audited("retail.customer", named(was), "{}");
        audited("retail.customer_group", "null", named(became));
        audited("retail.sale", "null", named(elsewhere));

        DatabaseMigrator.configure(url, "bms_owner", TestDatabase.OWNER_PASSWORD)
                .target("207")
                .load()
                .migrate();

        assertThat(owner.sql("SELECT string_agg(name, ', ' ORDER BY name) FROM retail_price_lists"
                                + " WHERE tenant_id = ? AND given_at IS NOT NULL")
                        .param(tenant)
                        .query(String.class)
                        .single())
                .isEqualTo("Test Became, Test Customer, Test Group, Test Was Before");
    }
}
