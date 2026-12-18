package com.rincoltech.bms.lending.watch.internal;

import com.github.kagkarlsson.scheduler.task.helper.RecurringTask;
import com.github.kagkarlsson.scheduler.task.helper.Tasks;
import com.github.kagkarlsson.scheduler.task.schedule.Schedules;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;

/**
 * The weekly note job (ADR-008, ADR-193 decision 4). It runs every 30 minutes and does nothing on a Monday before 07:00
 * Kampala time, so the week's note is made from Monday morning's book; any later tick of the week makes it for a business
 * that has none yet (one that switched the assistant on mid-week). A business with the assistant off costs one settings
 * read and no call; one business's failure is logged and does not stop the others.
 */
@Configuration(proxyBeanMethods = false)
class WatchJobs {

    static final String WEEKLY_NOTE = "lending.loan-watch-weekly-note";

    static final LocalTime EARLIEST = LocalTime.of(7, 0);

    private static final Logger log = LoggerFactory.getLogger(WatchJobs.class);

    @Bean
    RecurringTask<Void> loanWatchWeeklyNote(TenantJobs tenantJobs, WeeklyNotes notes, JdbcClient jdbc) {
        return Tasks.recurring(WEEKLY_NOTE, Schedules.fixedDelay(Duration.ofMinutes(30)))
                .execute((instance, context) ->
                        runFor(context.getExecution().executionTime, () -> lendingTenants(jdbc), tenantJobs, notes));
    }

    static List<UUID> lendingTenants(JdbcClient jdbc) {
        return jdbc.sql("SELECT app_list_active_tenants_with_module(?)")
                .param("lending")
                .query(UUID.class)
                .list();
    }

    /** False on a Monday before {@link #EARLIEST} on the Kampala clock. */
    static boolean due(Instant at) {
        ZonedDateTime local = at.atZone(BusinessClock.DEFAULT_ZONE);
        return local.getDayOfWeek() != DayOfWeek.MONDAY || !local.toLocalTime().isBefore(EARLIEST);
    }

    /** One run over the businesses the lister names; package visible so a test can drive it. */
    static void runFor(Instant dueAt, Supplier<List<UUID>> tenants, TenantJobs tenantJobs, WeeklyNotes notes) {
        if (!due(dueAt)) {
            return;
        }
        int failures = 0;
        // Not forEachActiveTenant: that wraps each business in one transaction and the gateway must run
        // outside one.
        for (UUID tenantId : tenants.get()) {
            try {
                tenantJobs.callAs(tenantId, notes::generate);
            } catch (RuntimeException e) {
                failures++;
                log.error(
                        "loan watch note failed for tenant {} error={}",
                        tenantId,
                        e.getClass().getSimpleName());
            }
        }
        if (failures > 0) {
            throw new IllegalStateException("loan watch note failed for " + failures + " tenant(s)");
        }
    }
}
