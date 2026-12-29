package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.lending.seed.internal.LendingSeeder;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.sql.Date;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Temporary (issue #1684): ways to take away the nights a loan did not have. Taken out before review. */
class PlanProbeIT extends IntegrationTest {

    @Autowired
    LendingSeeder seeder;

    @Autowired
    TenantJobs tenants;

    @Autowired
    JdbcClient jdbc;

    @Autowired
    DataSource dataSource;

    @Autowired
    PlatformTransactionManager transactions;

    static final class Captured extends RuntimeException {
        final String sql;

        Captured(String sql) {
            super(null, null, false, false);
            this.sql = sql;
        }
    }

    static void say(String line) {
        try {
            Files.writeString(Path.of("target/plan-probe.txt"), line + "\n", StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    private Map<String, String> ways(List<UUID> loans, List<LocalDate> from, LocalDate last) {
        JdbcClient catching = (JdbcClient) Proxy.newProxyInstance(
                JdbcClient.class.getClassLoader(), new Class<?>[] {JdbcClient.class}, (p, m, args) -> {
                    if (((String) args[0]).startsWith("WITH")) {
                        throw new Captured((String) args[0]);
                    }
                    return m.invoke(jdbc, args);
                });
        String sql;
        try {
            new Positions(catching, dataSource).rewrite(loans, from, last);
            throw new IllegalStateException("no statement");
        } catch (Captured c) {
            sql = c.sql;
        }
        int a = sql.indexOf("DELETE FROM lending_loan_daily_snapshots");
        int b = sql.indexOf("RETURNING 1", a);
        Map<String, String> ways = new LinkedHashMap<>();
        ways.put("1 as on main", sql);
        ways.put("2 by address", sql.substring(0, a) + """
                DELETE FROM lending_loan_daily_snapshots s WHERE s.ctid = ANY (ARRAY(
                    SELECT (SELECT o.ctid FROM lending_loan_daily_snapshots o
                             WHERE o.business_date = e.night AND o.loan_id = e.loan_id)
                      FROM every e
                     WHERE NOT EXISTS (SELECT 1 FROM fresh f WHERE f.loan_id = e.loan_id AND f.night = e.night)))
                """ + sql.substring(b));
        ways.put("3 by lists", sql.substring(0, a) + """
                DELETE FROM lending_loan_daily_snapshots s USING every e
                 WHERE s.business_date = ANY (ARRAY(SELECT DISTINCT night FROM every))
                   AND s.loan_id = ANY (CAST(:loans AS uuid[]))
                   AND s.business_date = e.night AND s.loan_id = e.loan_id
                   AND NOT EXISTS (SELECT 1 FROM fresh f WHERE f.loan_id = e.loan_id AND f.night = e.night)
                """ + sql.substring(b));
        return ways;
    }

    private void measure(String state, UUID tenant, int howMany, Integer nights) {
        tenants.callAs(tenant, () -> {
            for (int round = 1; round <= 2; round++) {
                for (int way = 0; way < 3; way++) {
                    int at = way;
                    int r = round;
                    new TransactionTemplate(transactions).execute(s -> {
                        s.setRollbackOnly();
                        jdbc.sql("SELECT set_config('statement_timeout', '8min', true), set_config('work_mem', '2MB', true)")
                                .query((rs, n) -> 0).list();
                        LocalDate last = jdbc.sql("SELECT max(business_date) FROM lending_loan_daily_snapshots")
                                .query(Date.class).single().toLocalDate();
                        List<UUID> loans = new ArrayList<>();
                        List<LocalDate> from = new ArrayList<>();
                        jdbc.sql("SELECT id, disbursed_on FROM lending_loans WHERE disbursed_on < ? ORDER BY disbursed_on, id LIMIT ?")
                                .params(Date.valueOf(last.minusDays(5)), howMany).query((rs, n) -> {
                                    loans.add(rs.getObject(1, UUID.class));
                                    from.add(nights == null ? rs.getDate(2).toLocalDate() : last.minusDays(nights - 1));
                                    return 0;
                                }).list();
                        Map.Entry<String, String> it = List.copyOf(ways(loans, from, last).entrySet()).get(at);
                        jdbc.sql("SELECT set_config('enable_nestloop', 'off', true), set_config('jit', 'off', true)")
                                .query((rs, n) -> 0).list();
                        long t0 = System.nanoTime();
                        List<String> plan = new ArrayList<>();
                        try {
                            var q = jdbc.sql((r == 1 ? "EXPLAIN (ANALYZE, TIMING OFF, SETTINGS) " : "") + it.getValue())
                                    .param("loans", loans.toArray(UUID[]::new))
                                    .param("from", from.stream().map(Date::valueOf).toArray(Date[]::new))
                                    .param("first", Date.valueOf(java.util.Collections.min(from)))
                                    .param("last", Date.valueOf(last));
                            plan = r == 1 ? q.query(String.class).list() : q.query((rs, n) -> "checked " + rs.getLong("checked")
                                    + " changed " + rs.getLong("changed") + " added " + rs.getLong("added") + " removed " + rs.getLong("removed")).list();
                        } catch (RuntimeException e) {
                            say("STOPPED: " + e.getMessage().substring(Math.max(0, e.getMessage().length() - 300)));
                        }
                        say("\n##### " + state + " | " + howMany + " loans, " + (nights == null ? "from their first day" : nights + " nights")
                                + " | " + it.getKey() + " | round " + r + " | TOOK " + (System.nanoTime() - t0) / 1_000_000 + " ms");
                        plan.forEach(PlanProbeIT::say);
                        return null;
                    });
                }
            }
            return null;
        });
    }

    private UUID seed(String name, int scale) {
        TestDatabase.Fixture t = TestDatabase.tenant(name, true);
        long t0 = System.nanoTime();
        seeder.seed(t.slug(), new LendingSeeder.Options(true, scale));
        say("\nseeded " + name + " in " + (System.nanoTime() - t0) / 1_000_000 + " ms");
        return t.tenantId();
    }

    @Test
    void plans() {
        for (String table : List.of("lending_loans", "lending_schedule_items", "lending_loan_transactions",
                "lending_repayment_allocations", "lending_item_waivers", "lending_loan_daily_snapshots",
                "lending_snapshot_marks", "lending_members", "lending_loan_product_versions")) {
            TestDatabase.owner().sql("ALTER TABLE " + table + " SET (autovacuum_enabled = false)").update();
        }
        seed("probe-one", 1);
        TestDatabase.owner().sql("ANALYZE").update();
        UUID two = seed("probe-two", 1);
        measure("a new lender beside one that is analysed", two, 55, null);
        measure("a new lender beside one that is analysed", two, 1, null);
        UUID big = seed("probe-big", 18);
        // Every loan on every night of a year, so that the table is as large as a book of that many running loans.
        int rows = TestDatabase.owner().sql("""
                        INSERT INTO lending_loan_daily_snapshots (tenant_id, business_date, loan_id, branch_id, officer_user_id, product_id,
                            principal_outstanding_minor, interest_outstanding_minor, arrears_minor, days_past_due, par_bucket)
                        SELECT l.tenant_id, CAST(g AS date), l.id, l.branch_id, l.officer_user_id, pv.product_id, 1, 1, 0, 0, 'current'
                          FROM lending_loans l JOIN lending_loan_product_versions pv ON pv.id = l.product_version_id
                         CROSS JOIN (SELECT max(business_date) AS last FROM lending_loan_daily_snapshots WHERE tenant_id = ?) m
                         CROSS JOIN LATERAL generate_series(m.last - 364, m.last, interval '1 day') g
                         WHERE l.tenant_id = ? ON CONFLICT DO NOTHING
                        """).params(big, big).update();
        say("filled up with " + rows + " nights; loans " + TestDatabase.owner().sql("SELECT count(*) FROM lending_loans WHERE tenant_id = ?")
                .param(big).query(Long.class).single());
        for (String state : List.of("a big new lender, not analysed", "the big lender, analysed")) {
            measure(state, big, 1, null);
            measure(state, big, 1, 4);
            measure(state, big, 41, null);
            measure(state, big, 200, 4);
            measure(state, big, 2000, 7);
            TestDatabase.owner().sql("ANALYZE").update();
        }
    }
}
