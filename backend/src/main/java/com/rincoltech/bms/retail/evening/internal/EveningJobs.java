package com.rincoltech.bms.retail.evening.internal;

import com.github.kagkarlsson.scheduler.task.helper.RecurringTask;
import com.github.kagkarlsson.scheduler.task.helper.Tasks;
import com.github.kagkarlsson.scheduler.task.schedule.Schedules;
import com.rincoltech.bms.core.jobs.TenantJobs;
import java.time.Duration;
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
            JdbcClient jdbc) {
        return Tasks.recurring(EVENING_REPORT, Schedules.fixedDelay(Duration.ofMinutes(5)))
                .execute((instance, context) -> {
                    List<UUID> tenants = retailTenants(jdbc);
                    rekeyReplies(tenants, tenantJobs, replies);
                    runFor(() -> tenants, tenantJobs, reports, settings);
                });
    }

    /**
     * Issue #1333: re-keys the reply rows written before the keyed number hash, at every retail business whether its evening
     * report is on or not, so no unkeyed hash outlives the first pass. A failure is logged and never stops the report.
     */
    static void rekeyReplies(List<UUID> tenants, TenantJobs tenantJobs, EveningReplies replies) {
        for (UUID tenantId : tenants) {
            try {
                tenantJobs.callAs(tenantId, replies::rekeyBound);
            } catch (RuntimeException e) {
                log.error(
                        "evening report replies not re-keyed for tenant {} error={}",
                        tenantId,
                        e.getClass().getSimpleName());
            }
        }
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
