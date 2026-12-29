package com.rincoltech.bms.lending.insights.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.seed.internal.LendingSeeder;
import java.lang.reflect.Proxy;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Issue #1664, ADR-223: what was owed on a past day is worked out without nested loops. For a lender the tables had no statistics of,
 * the planner chose them, and one batch of the correction took 6 seconds instead of 0.4, and more with every loan. Each run is
 * planned for its own loans and nights as well (issue #1684). The settings are read where the statement runs, since a time or a
 * plan would depend on the machine and on what other tests left in the tables.
 */
class StoredNightsPlanIT extends IntegrationTest {

    @Autowired
    LendingSeeder seeder;

    @Autowired
    TenantJobs tenants;

    @Autowired
    JdbcClient jdbc;

    @Autowired
    DataSource dataSource;

    @Autowired
    BusinessClock clock;

    @Autowired
    PlatformTransactionManager transactions;

    private String settings() {
        return jdbc.sql("SELECT current_setting('enable_nestloop') || ' ' || current_setting('jit') || ' '"
                        + " || current_setting('plan_cache_mode')")
                .query(String.class)
                .single();
    }

    @Test
    void everyReadingOfAPastDayRunsWithoutNestedLoopsAndPutsTheSettingsBack() {
        TestDatabase.Fixture t = TestDatabase.tenant("nights-plan", true);
        seeder.seed(t.slug());
        LocalDate today = clock.today(BusinessClock.DEFAULT_ZONE);
        List<String> during = new ArrayList<>();
        JdbcClient watched = (JdbcClient) Proxy.newProxyInstance(
                JdbcClient.class.getClassLoader(), new Class<?>[] {JdbcClient.class}, (proxy, method, args) -> {
                    if (((String) args[0]).startsWith("WITH ")) {
                        during.add(settings());
                    }
                    return method.invoke(jdbc, args);
                });
        Positions positions = new Positions(watched, dataSource);
        tenants.callAs(
                t.tenantId(),
                () -> new TransactionTemplate(transactions).execute(s -> {
                    String before = settings();
                    assertThat(before).startsWith("on ").endsWith(" auto");
                    UUID loan = jdbc.sql("SELECT id FROM lending_loans WHERE status = 'active' ORDER BY id LIMIT 1")
                            .query(UUID.class)
                            .single();

                    assertThat(positions.writeSnapshot(today)).isPositive();
                    assertThat(settings()).isEqualTo(before);
                    assertThat(positions
                                    .rewrite(List.of(loan), List.of(today), today)
                                    .checked())
                            .isEqualTo(1);
                    assertThat(settings()).isEqualTo(before);
                    assertThat(positions.lateOn(
                                    new Scope(today, today, today, null, null, null, "UGX"),
                                    today,
                                    BusinessClock.DEFAULT_ZONE))
                            .isNotNull();
                    assertThat(settings()).isEqualTo(before);
                    return null;
                }));
        assertThat(during).containsOnly("off off force_custom_plan").hasSize(3);
    }
}
