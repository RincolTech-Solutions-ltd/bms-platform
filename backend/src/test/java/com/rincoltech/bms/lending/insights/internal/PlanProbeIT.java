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
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Temporary (issue #1664): what the database plans for the correction of stored nights. Taken out before review. */
class PlanProbeIT extends IntegrationTest {

    @Autowired
    LendingSeeder seeder;

    @Autowired
    TenantJobs tenants;

    @Autowired
    JdbcClient jdbc;

    @Autowired
    org.springframework.context.ApplicationContext context;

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
            Files.writeString(
                    Path.of("target/plan-probe.txt"),
                    line + "\n",
                    StandardOpenOption.CREATE,
                    StandardOpenOption.APPEND);
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    private String rewriteSql(List<UUID> loans, List<LocalDate> from, LocalDate last) {
        JdbcClient catching = (JdbcClient) Proxy.newProxyInstance(
                JdbcClient.class.getClassLoader(), new Class<?>[] {JdbcClient.class}, (p, m, args) -> {
                    if (((String) args[0]).startsWith("WITH")) {
                        throw new Captured((String) args[0]);
                    }
                    return m.invoke(jdbc, args);
                });
        try {
            new Positions(catching, dataSource).rewrite(loans, from, last);
        } catch (Captured c) {
            return c.sql;
        }
        throw new IllegalStateException("no statement");
    }

    private void explain(String state, UUID tenant, boolean nestloop) {
        tenants.callAs(tenant, () -> new TransactionTemplate(transactions).execute(s -> {
            s.setRollbackOnly();
            jdbc.sql("SELECT set_config('statement_timeout', '8min', true)").query((rs, n) -> 0).list();
            LocalDate last = jdbc.sql("SELECT max(business_date) FROM lending_loan_daily_snapshots")
                    .query(Date.class).single().toLocalDate();
            List<UUID> loans = new ArrayList<>();
            List<LocalDate> from = new ArrayList<>();
            long[] nights = {0};
            jdbc.sql("SELECT loan_id, min(from_date) AS since FROM lending_snapshot_marks GROUP BY loan_id"
                    + " ORDER BY min(created_at), loan_id").query((rs, n) -> {
                        LocalDate d = rs.getDate(2).toLocalDate();
                        long of = Math.max(0, ChronoUnit.DAYS.between(d, last) + 1);
                        if (nights[0] + of <= SnapshotRewriter.NIGHTS) {
                            loans.add(rs.getObject(1, UUID.class));
                            from.add(d);
                            nights[0] += of;
                        }
                        return 0;
                    }).list();
            String sql = rewriteSql(loans, from, last);
            say("\n##### " + state + " | nested loops " + (nestloop ? "as the planner likes" : "off") + " | loans "
                    + loans.size() + " nights " + nights[0]);
            jdbc.sql("SELECT set_config('enable_nestloop', ?, true), set_config('jit', ?, true)")
                    .params(nestloop ? "on" : "off", nestloop ? "on" : "off").query((rs, n) -> 0).list();
            long t0 = System.nanoTime();
            try {
                List<String> plan = jdbc.sql("EXPLAIN (ANALYZE, TIMING OFF, SETTINGS) " + sql)
                        .param("loans", loans.toArray(UUID[]::new))
                        .param("from", from.stream().map(Date::valueOf).toArray(Date[]::new))
                        .param("first", Date.valueOf(java.util.Collections.min(from)))
                        .param("last", Date.valueOf(last))
                        .query(String.class).list();
                plan.forEach(PlanProbeIT::say);
            } catch (RuntimeException e) {
                say("STOPPED: " + e.getMessage().substring(Math.max(0, e.getMessage().length() - 200)));
            }
            say("TOOK " + (System.nanoTime() - t0) / 1_000_000 + " ms");
            return null;
        }));
    }

    private UUID seed(String name, int scale) {
        TestDatabase.Fixture t = TestDatabase.tenant(name, true);
        long t0 = System.nanoTime();
        seeder.seed(t.slug(), new LendingSeeder.Options(true, scale));
        say("\nseeded " + name + " in " + (System.nanoTime() - t0) / 1_000_000 + " ms");
        return t.tenantId();
    }

    private void state(String state, UUID tenant) {
        for (String table : List.of("lending_loans", "lending_schedule_items", "lending_loan_transactions",
                "lending_repayment_allocations", "lending_item_waivers", "lending_loan_daily_snapshots")) {
            say(state + " " + table + ": rows " + TestDatabase.owner().sql("SELECT count(*) FROM " + table)
                    .query(Long.class).single() + ", planner thinks " + TestDatabase.owner()
                    .sql("SELECT reltuples::bigint FROM pg_class WHERE relname = ?").param(table)
                    .query(Long.class).single());
        }
        explain(state, tenant, false);
        explain(state, tenant, true);
    }

    @Test
    void plans() {
        for (String table : List.of("lending_loans", "lending_schedule_items", "lending_loan_transactions",
                "lending_repayment_allocations", "lending_item_waivers", "lending_loan_daily_snapshots",
                "lending_snapshot_marks", "lending_members", "lending_loan_product_versions")) {
            TestDatabase.owner().sql("ALTER TABLE " + table + " SET (autovacuum_enabled = false)").update();
        }
        UUID one = seed("probe-one", 1);
        TestDatabase.owner().sql("ANALYZE").update();
        UUID two = seed("probe-two", 1);
        state("C a new lender beside one that is analysed", two);
        UUID six = seed("probe-six", 6);
        state("E a new lender with six times the loans", six);
        long t0 = System.nanoTime();
        int batches = StoredNights.work(context, six);
        say("the whole correction of the big one: " + batches + " batches in " + (System.nanoTime() - t0) / 1_000_000 + " ms");
        TestDatabase.owner().sql("ANALYZE").update();
        long t1 = System.nanoTime();
        batches = StoredNights.work(context, two);
        say("of the small one, analysed: " + batches + " batches in " + (System.nanoTime() - t1) / 1_000_000 + " ms");
    }
}
