package com.rincoltech.bms.lending.insights.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.insights.internal.Positions.Position;
import com.rincoltech.bms.lending.seed.internal.LendingSeeder;
import java.time.LocalDate;
import java.util.List;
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

    /**
     * A loan brought in by mistake and undone ends cancelled and keeps its day, its schedule and the day it was brought in: it is
     * late on no day, and does not move the day from which the book is whole.
     */
    @Test
    void aLoanWhoseBringInWasUndoneIsLateOnNoDay() {
        TestDatabase.Fixture t = TestDatabase.tenant("late-undone", true);
        seeder.seed(t.slug());
        LocalDate today = clock.today(BusinessClock.DEFAULT_ZONE);
        LocalDate then = today.minusDays(3);
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        Scope all = new Scope(today, today, today, null, null, null, "UGX");
        java.util.function.Function<LocalDate, Long> late = day -> tenants.callAsTenant(
                t.slug(), "lending", () -> tx.execute(s -> positions.lateOn(all, day, BusinessClock.DEFAULT_ZONE)));
        TestDatabase.owner()
                .sql("UPDATE lending_loans SET created_at = created_at - interval '5 years' WHERE tenant_id = ?")
                .param(t.tenantId())
                .update();
        Position one = tenants.callAsTenant(
                        t.slug(),
                        "lending",
                        () -> tx.execute(s -> positions.live(all).stream()
                                .filter(p -> p.daysPastDue() > 5)
                                .findFirst()))
                .orElseThrow();
        long before = late.apply(today);
        assertThat(late.apply(then)).isNotNull();

        TestDatabase.owner()
                .sql("UPDATE lending_loans SET status = 'cancelled', go_live_on = ?, brought_in_on = ? WHERE id = ?")
                .params(java.sql.Date.valueOf(today), java.sql.Date.valueOf(today), one.loanId())
                .update();

        assertThat(late.apply(today)).isEqualTo(before - one.arrearsMinor());
        assertThat(late.apply(then)).as("brought in today and undone").isNotNull();

        // Settled loans are left unread where that changes nothing: read as if they ran still, every day gives the
        // same.
        List<LocalDate> days = java.util.stream.IntStream.rangeClosed(0, 12)
                .mapToObj(k -> today.minusDays(15L * k))
                .toList();
        List<Long> told = days.stream().map(late).toList();
        assertThat(TestDatabase.owner()
                        .sql("UPDATE lending_loans SET status = 'active' WHERE tenant_id = ? AND status = 'closed'")
                        .param(t.tenantId())
                        .update())
                .isPositive();
        assertThat(days.stream().map(late).toList()).isEqualTo(told);
    }
}
