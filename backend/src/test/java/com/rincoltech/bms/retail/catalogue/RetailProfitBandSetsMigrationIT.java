package com.rincoltech.bms.retail.catalogue;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.DatabaseMigrator;
import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * Issue #1064: V163 keeps every band V158 stored as the general bands, untouched, with its version, and the floor reads
 * them exactly as before for an item with no set. It is replayed on a scratch database migrated to the migration before
 * it, with fabricated bands written as the previous release would have left them.
 */
class RetailProfitBandSetsMigrationIT extends IntegrationTest {

    static final String PLAN = "00000000-0000-4000-8000-000000000001";
    static final int VERSION = 163;
    static final Pattern SQL = Pattern.compile("V(\\d+)__.*\\.sql");

    /** The migration before V163 in the folder, so a renumbering at merge keeps the test true. */
    static int previous() throws Exception {
        try (Stream<Path> listed = Files.list(Path.of("src/main/resources/db/migration"))) {
            return listed.map(p -> SQL.matcher(p.getFileName().toString()))
                    .filter(Matcher::matches)
                    .mapToInt(m -> Integer.parseInt(m.group(1)))
                    .filter(v -> v < VERSION)
                    .max()
                    .orElseThrow();
        }
    }

    @Test
    void theExistingBandsBecomeTheGeneralBandsWithNoLoss() throws Exception {
        String database = "band_sets_replay_" + UUID.randomUUID().toString().replace("-", "");
        String url = TestDatabase.scratchDatabase(database);
        JdbcClient owner =
                JdbcClient.create(new DriverManagerDataSource(url, "bms_owner", TestDatabase.OWNER_PASSWORD));
        DatabaseMigrator.configure(url, "bms_owner", TestDatabase.OWNER_PASSWORD)
                .target(String.valueOf(previous()))
                .load()
                .migrate();

        UUID t = UUID.randomUUID();
        owner.sql("INSERT INTO tenants (id, slug, name, plan_id) VALUES (?, 'bands-1064', 'Test Shop Bands', '" + PLAN
                        + "')")
                .param(t)
                .update();
        for (long[] b : new long[][] {{0, 300}, {2_001, 500}, {5_001, 2_000}}) {
            owner.sql("INSERT INTO retail_profit_bands (tenant_id, from_cost_minor, min_profit_minor) VALUES (?, ?, ?)")
                    .params(t, b[0], b[1])
                    .update();
        }
        owner.sql("INSERT INTO retail_profit_band_settings (tenant_id, version) VALUES (?, 2)")
                .param(t)
                .update();

        DatabaseMigrator.configure(url, "bms_owner", TestDatabase.OWNER_PASSWORD)
                .target(String.valueOf(VERSION))
                .load()
                .migrate();

        assertThat(owner.sql("SELECT string_agg(from_cost_minor || ':' || min_profit_minor || ':'"
                                + " || coalesce(band_set_id::text, 'general'), ' ' ORDER BY from_cost_minor)"
                                + " FROM retail_profit_bands WHERE tenant_id = ?")
                        .param(t)
                        .query(String.class)
                        .single())
                .isEqualTo("0:300:general 2001:500:general 5001:2000:general");
        assertThat(owner.sql("SELECT version FROM retail_profit_band_settings WHERE tenant_id = ?")
                        .param(t)
                        .query(Integer.class)
                        .single())
                .isEqualTo(2);
        assertThat(owner.sql("SELECT count(*) FROM retail_profit_band_sets WHERE tenant_id = ?")
                        .param(t)
                        .query(Long.class)
                        .single())
                .isZero();

        // The floor, bound to the tenant as the application is: the general bands for an item with no set, by the old
        // one argument form and the new three argument form alike.
        String floors = owner.sql("""
                        SELECT set_config('app.tenant_id', ?, false)
                               || ' ' || bms_retail_profit_floor(2000)
                               || ' ' || bms_retail_profit_floor(2001::bigint, NULL::uuid, NULL::uuid)
                               || ' ' || bms_retail_profit_floor(6000::bigint, ?::uuid, NULL::uuid)
                        """)
                .params(t.toString(), UUID.randomUUID())
                .query(String.class)
                .single();
        assertThat(floors).isEqualTo(t + " 2300 2501 8000");
    }
}
