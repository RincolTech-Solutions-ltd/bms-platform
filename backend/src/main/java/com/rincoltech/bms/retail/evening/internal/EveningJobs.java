package com.rincoltech.bms.retail.evening.internal;

import com.github.kagkarlsson.scheduler.task.helper.RecurringTask;
import com.github.kagkarlsson.scheduler.task.helper.Tasks;
import com.github.kagkarlsson.scheduler.task.schedule.Schedules;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;

/**
 * The evening report job (issue #1144, ADR-170), on the daily digest's rules (ADR-008, ADR-030): every 5 minutes, each active
 * business with the retail module that the operator has opened, in turn, outside a transaction, one business's failure logged
 * without stopping the others. A business not on the operator's list costs nothing; one that is off costs one settings read.
 */
@Configuration(proxyBeanMethods = false)
class EveningJobs {

    static final String EVENING_REPORT = "retail.evening-report";

    private static final Logger log = LoggerFactory.getLogger(EveningJobs.class);

    @Bean
    RecurringTask<Void> retailEveningReport(
            TenantJobs tenantJobs,
            EveningReportService reports,
            EveningSettingsService settings,
            EveningReplies replies,
            JdbcClient jdbc,
            BusinessClock clock) {
        RekeyPass rekeys = new RekeyPass(clock.now());
        return Tasks.recurring(EVENING_REPORT, Schedules.fixedDelay(Duration.ofMinutes(5)))
                .execute((instance, context) -> {
                    List<UUID> tenants = retailTenants(jdbc);
                    if (rekeys.due()) {
                        rekeys.after(rekeyReplies(tenants, tenantJobs, replies), clock.now());
                    }
                    runFor(() -> tenants, tenantJobs, reports, settings);
                });
    }

    /** What one re-key pass did: rows re-keyed in all, and businesses whose re-key failed. */
    record RekeyResult(int rekeyed, int failures) {}

    /**
     * When the re-key pass of the reply rows still runs (issue #1344, review of #1343). It runs every 5 minutes until one full
     * pass, begun at least {@link #SETTLED} after this instance started, re-keys nothing and fails nowhere: then no unkeyed row
     * is left, and the pass stops until the next start. The wait covers a deploy, when an instance of the previous build may
     * still write a row unkeyed (V186); a row it writes later still is re-keyed by its business's next reply or delivery
     * ({@link EveningReplies#rekey}), which every reader of the rows runs first.
     */
    static final class RekeyPass {
        static final Duration SETTLED = Duration.ofMinutes(15);

        private final Instant started;
        private volatile boolean done;

        RekeyPass(Instant started) {
            this.started = started;
        }

        boolean due() {
            return !done;
        }

        void after(RekeyResult result, Instant now) {
            if (result.rekeyed() == 0 && result.failures() == 0 && !now.isBefore(started.plus(SETTLED))) {
                done = true;
                log.info("evening report replies all keyed; the re-key pass stops until the next start");
            }
        }
    }

    /**
     * Issue #1333: re-keys the reply rows written before the keyed number hash, at every retail business whether its evening
     * report is on or not, so no unkeyed hash outlives the first pass. A failure is logged and never stops the report.
     */
    static RekeyResult rekeyReplies(List<UUID> tenants, TenantJobs tenantJobs, EveningReplies replies) {
        int rekeyed = 0;
        int failures = 0;
        for (UUID tenantId : tenants) {
            try {
                Integer n = tenantJobs.callAs(tenantId, replies::rekeyBound);
                rekeyed += n == null ? 0 : n;
            } catch (RuntimeException e) {
                failures++;
                log.error(
                        "evening report replies not re-keyed for tenant {} error={}",
                        tenantId,
                        e.getClass().getSimpleName());
            }
        }
        return new RekeyResult(rekeyed, failures);
    }

    static List<UUID> retailTenants(JdbcClient jdbc) {
        return jdbc.sql("SELECT app_list_active_tenants_with_module(?)")
                .param("retail")
                .query(UUID.class)
                .list();
    }

    static void runFor(
            Supplier<List<UUID>> tenants,
            TenantJobs tenantJobs,
            EveningReportService reports,
            EveningSettingsService settings) {
        int failures = 0;
        for (UUID tenantId : tenants.get()) {
            if (!settings.allowed(tenantId)) {
                continue;
            }
            try {
                tenantJobs.callAs(tenantId, reports::sendIfDue);
            } catch (RuntimeException e) {
                failures++;
                log.error(
                        "evening report failed for tenant {} error={}",
                        tenantId,
                        e.getClass().getSimpleName());
            }
        }
        if (failures > 0) {
            throw new IllegalStateException("evening report failed for " + failures + " tenant(s)");
        }
    }
}
