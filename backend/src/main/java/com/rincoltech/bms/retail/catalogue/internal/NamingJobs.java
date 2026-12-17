package com.rincoltech.bms.retail.catalogue.internal;

import com.github.kagkarlsson.scheduler.task.helper.RecurringTask;
import com.github.kagkarlsson.scheduler.task.helper.Tasks;
import com.github.kagkarlsson.scheduler.task.schedule.Schedules;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.LocalTime;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The nightly retention of {@code retail_naming_answers} (issue #1207, ADR-186): answers past 30 days are deleted for
 * every business at once, suspended and closed ones included, next to the AI assistant's own call log housekeeping
 * (03:20). One database function does it (V174, {@code retail_naming_answers_purge}), as for the password reset links:
 * a job has no tenant bound, so a plain DELETE by the application role would see no row, and the role has no DELETE
 * grant on the table.
 */
@Configuration(proxyBeanMethods = false)
class NamingJobs {

    static final String PURGE = "retail.catalogue.naming-answers-purge";

    @Bean
    RecurringTask<Void> namingAnswersPurge(NamingRepository repo, PlatformTransactionManager transactions) {
        TransactionTemplate tx = new TransactionTemplate(transactions);
        return Tasks.recurring(PURGE, Schedules.daily(BusinessClock.DEFAULT_ZONE, LocalTime.of(3, 30)))
                .execute((instance, context) -> tx.execute(status -> repo.purge()));
    }
}
