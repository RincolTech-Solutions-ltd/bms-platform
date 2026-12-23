package com.rincoltech.bms.lending.insights.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.insights.internal.Positions.Position;
import com.rincoltech.bms.lending.seed.internal.LendingSeeder;
import java.time.LocalDate;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** What was late on a day, worked out from schedules and the days of payments (issue #1435), is of today what the live book says. */
class LateOnIT extends IntegrationTest {

    @Autowired
    LendingSeeder seeder;

    @Autowired
    TenantJobs tenants;

    @Autowired
    Positions positions;

    @Autowired
    BusinessClock clock;

    @Autowired
    PlatformTransactionManager transactionManager;

    @Test
    void whatIsLateTodayIsWhatTheLiveBookSays() {
        TestDatabase.Fixture t = TestDatabase.tenant("late-on", true);
        seeder.seed(t.slug());
        LocalDate today = clock.today(BusinessClock.DEFAULT_ZONE);
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        Scope all = new Scope(today, today, today, null, null, null, "UGX");
        long live = tenants.callAsTenant(
                t.slug(),
                "lending",
                () -> tx.execute(s -> positions.live(all).stream()
                        .mapToLong(Position::arrearsMinor)
                        .sum()));
        Long worked = tenants.callAsTenant(
                t.slug(), "lending", () -> tx.execute(s -> positions.lateOn(all, today, BusinessClock.DEFAULT_ZONE)));
        assertThat(live).isPositive();
        assertThat(worked).isEqualTo(live);
        // The seed entered its loans today: of a day before that nothing is claimed.
        Long before = tenants.callAsTenant(
                t.slug(),
                "lending",
                () -> tx.execute(s -> positions.lateOn(all, LocalDate.of(2000, 1, 1), BusinessClock.DEFAULT_ZONE)));
        assertThat(before).isNull();
    }
}
