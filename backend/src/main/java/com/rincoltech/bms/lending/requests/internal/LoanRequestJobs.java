package com.rincoltech.bms.lending.requests.internal;

import com.github.kagkarlsson.scheduler.task.helper.RecurringTask;
import com.github.kagkarlsson.scheduler.task.helper.Tasks;
import com.github.kagkarlsson.scheduler.task.schedule.Schedules;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.LocalTime;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.simple.JdbcClient;

@Configuration(proxyBeanMethods = false)
class LoanRequestJobs {

    private static final Logger log = LoggerFactory.getLogger(LoanRequestJobs.class);

    static final String RETENTION = "lending.loan-request-retention";

    /**
     * Deletes a request 90 days after the answer, or 90 days after the last sending when nobody answered, with its earlier versions. The page
     * tells the customer "within 6 months", which holds for a request answered on its last day too. Every night for every business, also a
     * suspended one or one that has switched lending off, so through a definer function (V209).
     */
    @Bean
    RecurringTask<Void> loanRequestRetention(JdbcClient jdbc) {
        return Tasks.recurring(RETENTION, Schedules.daily(BusinessClock.DEFAULT_ZONE, LocalTime.of(2, 20)))
                .execute((instance, context) -> log.info(
                        "job {} deleted {} request(s)",
                        RETENTION,
                        jdbc.sql("SELECT lending_loan_requests_housekeeping()")
                                .query(Integer.class)
                                .single()));
    }
}
