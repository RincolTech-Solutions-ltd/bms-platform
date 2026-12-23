package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.lending.insights.GoldenModel;
import com.rincoltech.bms.lending.insights.GoldenModel.Pos;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook;
import com.rincoltech.bms.lending.insights.internal.MadeUpBook.Pattern;
import com.rincoltech.bms.lending.insights.internal.StoredNights;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import java.sql.Connection;
import java.sql.Date;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1443, ADR-222: whatever is recorded with an earlier date, every stored night ends as {@link GoldenModel} works it out from
 * the raw rows, which shares no code with the statement under test.
 */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
@TestPropertySource(
        properties = {
            "spring.datasource.hikari.maximum-pool-size=4",
            "db-scheduler.enabled=false",
            "bms.ai.provider=recording",
            "bms.ai.model=stored-nights-test-model",
            "bms.ai.price-input-micro-per-million=100000",
            "bms.ai.price-output-micro-per-million=500000"
        })
class StoredNightsIT extends LendingBookFixtures {

    private static final LocalDate TODAY = LocalDate.of(2026, 12, 23);
    private static final LocalDate LAST = TODAY.minusDays(1);

    @Autowired
    ApplicationContext context;

    /** Three loans from September on, none paid: borrower 1 monthly, 2 weekly, 3 all at the end. */
    private void book() {
        for (MadeUpBook.Lent l : List.of(
                MadeUpBook.loan(1, 600_000, 1000, Pattern.MONTHLY, 6, LocalDate.of(2026, 9, 10)),
                MadeUpBook.loan(2, 300_000, 500, Pattern.WEEKLY, 8, LocalDate.of(2026, 10, 5)),
                MadeUpBook.loan(3, 500_000, 1000, Pattern.ONCE, 2, LocalDate.of(2026, 9, 20)))) {
            on(l.on());
            lend(l, t.headOffice());
        }
        on(TODAY);
        nights(LocalDate.of(2026, 9, 10), LAST);
        StoredNights.work(context, t.tenantId());
        right();
    }

    private void nights(LocalDate from, LocalDate to) {
        tenantJobs.callAs(
                t.tenantId(), () -> new TransactionTemplate(transactions).execute(s -> snapshots.backfill(from, to)));
    }

    /** The loans whose stored nights differ from the model, over every night up to the last one stored. */
    private long wrong() {
        GoldenModel golden = GoldenModel.load(t.tenantId());
        Map<LocalDate, Map<UUID, Pos>> stored = new HashMap<>();
        TestDatabase.owner()
                .sql(
                        "SELECT business_date, loan_id, principal_outstanding_minor, interest_outstanding_minor, arrears_minor,"
                                + " days_past_due FROM lending_loan_daily_snapshots WHERE tenant_id = ?")
                .param(t.tenantId())
                .query((rs, n) -> stored.computeIfAbsent(rs.getDate(1).toLocalDate(), k -> new HashMap<>())
                        .put(
                                rs.getObject(2, UUID.class),
                                new Pos(
                                        rs.getObject(2, UUID.class),
                                        rs.getLong(3),
                                        rs.getLong(4),
                                        rs.getLong(5),
                                        rs.getInt(6))))
                .list();
        return LocalDate.of(2026, 9, 1)
                .datesUntil(TODAY)
                .filter(d -> !golden.asOf(d).equals(stored.getOrDefault(d, Map.of())))
                .count();
    }

    private void right() {
        assertThat(wrong()).isZero();
        assertThat(count("SELECT count(*) FROM lending_snapshot_marks WHERE tenant_id = ?"))
                .isZero();
    }

    /** Something was recorded: the nights are wrong until the job has been, and right after it; and a second round finds nothing. */
    private void putRight(String what, long atLeast) {
        assertThat(wrong()).as("%s, before", what).isGreaterThanOrEqualTo(atLeast);
        assertThat(StoredNights.work(context, t.tenantId())).as(what).isPositive();
        right();
        assertThat(StoredNights.work(context, t.tenantId())).as(what).isZero();
    }

    private long count(String sql) {
        return TestDatabase.owner()
                .sql(sql)
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    private UUID loan(int borrower) {
        return TestDatabase.owner()
                .sql("SELECT l.id FROM lending_loans l JOIN lending_members m ON m.id = l.member_id"
                        + " WHERE l.tenant_id = ? AND m.full_name = ?")
                .params(t.tenantId(), MadeUpBook.borrower(borrower))
                .query(UUID.class)
                .single();
    }

    private String pay(UUID loan, long minor, LocalDate on) {
        ok(send(
                HttpMethod.POST,
                LOANS + "/" + loan + "/repayments",
                keyed(cashier, permissionsOf("cashier")),
                Map.of("amount_minor", minor, "value_date", on.toString(), "payment_method_key", "cash")));
        return TestDatabase.owner()
                .sql("SELECT id::text FROM lending_loan_transactions WHERE loan_id = ? AND txn_type = 'repayment'"
                        + " ORDER BY created_at DESC LIMIT 1")
                .param(loan)
                .query(String.class)
                .single();
    }

    @Test
    void frArr12_everyNightFollowsWhatIsRecordedWithAnEarlierDate() {
        book();
        UUID monthly = loan(1);
        UUID weekly = loan(2);
        UUID once = loan(3);

        String paid = pay(monthly, 160_000, LocalDate.of(2026, 10, 12));
        putRight("a payment typed in ten weeks later", 60);

        pay(monthly, 50_000, LocalDate.of(2026, 11, 5));
        putRight("a second one, still in the past", 40);

        // The later payment moves to the instalments of the one taken back.
        JsonNode asked = ok(send(
                HttpMethod.POST,
                LOANS + "/" + monthly + "/transactions/" + paid + "/reverse",
                keyed(cashier, permissionsOf("cashier")),
                Map.of("reason", "Test keying error")));
        approve(asked);
        putRight("a payment reversed today counts on no night", 60);

        UUID accountant = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, phone_e164, status)"
                        + " VALUES (?, ?, 'staff', 'Test Staff 01', '+256700000091', 'active')")
                .params(accountant, t.tenantId())
                .update();
        TestDatabase.owner().sql("""
                        INSERT INTO lending_item_waivers (id, tenant_id, loan_id, schedule_item_id, component, amount_minor,
                            business_date, reason, requested_by)
                        SELECT gen_random_uuid(), i.tenant_id, i.loan_id, i.id, 'interest', 5000, DATE '2026-11-20', 'Test', ?
                          FROM lending_schedule_items i WHERE i.loan_id = ? AND i.item_no = 2
                        """).params(accountant, weekly).update();
        TestDatabase.owner()
                .sql("UPDATE lending_schedule_items SET interest_waived_minor = 5000 WHERE loan_id = ? AND item_no = 2")
                .param(weekly)
                .update();
        putRight("interest waived from an earlier day", 30);

        TestDatabase.owner()
                .sql("UPDATE lending_loans SET written_off_on = DATE '2026-12-01' WHERE id = ?")
                .param(once)
                .update();
        putRight("written off from an earlier day", 22);

        TestDatabase.owner()
                .sql("UPDATE lending_loans SET restructured_on = DATE '2026-12-10' WHERE id = ?")
                .param(weekly)
                .update();
        putRight("renewed from an earlier day", 13);

        TestDatabase.owner()
                .sql("UPDATE lending_loans SET status = 'cancelled' WHERE id = ?")
                .param(monthly)
                .update();
        putRight("a bring-in undone", 80);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM lending_loan_daily_snapshots WHERE loan_id = ?")
                        .param(monthly)
                        .query(Long.class)
                        .single())
                .isZero();
    }

    /** A corrected night keeps the branch it was stored with, and what is recorded for today leaves the stored nights alone. */
    @Test
    void frArr12_aCorrectedNightKeepsItsBranch() {
        book();
        UUID weekly = loan(2);
        TestDatabase.owner()
                .sql("UPDATE lending_loans SET branch_id = ? WHERE id = ?")
                .params(t.secondBranch(), weekly)
                .update();
        pay(weekly, 40_000, LocalDate.of(2026, 11, 2));
        putRight("a payment after the loan moved", 50);
        assertThat(TestDatabase.owner()
                        .sql("SELECT DISTINCT branch_id FROM lending_loan_daily_snapshots WHERE loan_id = ?")
                        .param(weekly)
                        .query(UUID.class)
                        .list())
                .containsExactly(t.headOffice());
        pay(weekly, 10_000, TODAY);
        assertThat(wrong()).isZero();
        StoredNights.work(context, t.tenantId());
        right();
    }

    /** While the nightly job writes, the correction waits for its next round and its marks stay. */
    @Test
    void frArr12_theNightlyJobAndTheCorrectionNeverWriteTogether() throws Exception {
        book();
        pay(loan(1), 160_000, LocalDate.of(2026, 10, 12));
        try (Connection held = TestDatabase.ownerDataSource().getConnection()) {
            held.setAutoCommit(false);
            try (var lock = held.prepareStatement(
                    "SELECT pg_advisory_xact_lock(hashtextextended(? || ':lending.snapshots', 0))")) {
                lock.setString(1, t.tenantId().toString());
                lock.execute();
            }
            assertThat(StoredNights.work(context, t.tenantId())).isZero();
            assertThat(wrong()).isPositive();
            assertThat(count("SELECT count(*) FROM lending_snapshot_marks WHERE tenant_id = ?"))
                    .isPositive();
            held.rollback();
        }
        putRight("once the nightly job is done", 60);
    }

    /** One business that fails does not keep the others from being put right, and the job still ends as failed. */
    @Test
    void frArr12_aBusinessThatFailsDoesNotStopTheOthers() {
        book();
        pay(loan(1), 160_000, LocalDate.of(2026, 10, 12));
        assertThat(wrong()).isPositive();
        org.assertj.core.api.Assertions.assertThatIllegalStateException()
                .isThrownBy(() -> StoredNights.roundWithAFailingBusiness(context, t.tenantId()))
                .withMessage("another business failed");
        right();
    }

    /** A lender that never paid out a loan has nothing to rewrite, and its report is finished at once. */
    @Test
    void frArr12_aLenderWithNoLoanIsFinishedAtOnce() {
        StoredNights.markWholeBook(context, t.tenantId());
        assertThat(count(
                        "SELECT count(*) FROM lending_snapshot_rewrites WHERE tenant_id = ? AND finished_at IS NOT NULL"
                                + " AND loans = 0"))
                .isEqualTo(1);
    }

    /** Behind its switch, once over a whole book stored before there were marks, with a report of what it changed. */
    @Test
    void frArr12_theWholeBookIsRewrittenOnceWithAReport() {
        book();
        int changed = TestDatabase.owner()
                .sql("UPDATE lending_loan_daily_snapshots SET arrears_minor = arrears_minor + 1"
                        + " WHERE tenant_id = ? AND business_date >= ?")
                .params(t.tenantId(), Date.valueOf(TODAY.minusDays(20)))
                .update();
        int removed = TestDatabase.owner()
                .sql("DELETE FROM lending_loan_daily_snapshots WHERE tenant_id = ? AND business_date = ?")
                .params(t.tenantId(), Date.valueOf(TODAY.minusDays(40)))
                .update();
        assertThat(StoredNights.work(context, t.tenantId())).isZero();
        StoredNights.markWholeBook(context, t.tenantId());
        StoredNights.markWholeBook(context, t.tenantId());
        putRight("the whole book", 21);
        Map<String, Object> report = TestDatabase.owner()
                .sql("SELECT * FROM lending_snapshot_rewrites WHERE tenant_id = ?")
                .param(t.tenantId())
                .query()
                .singleRow();
        assertThat(report)
                .containsEntry("loans", 3L)
                .containsEntry("rows_changed", (long) changed)
                .containsEntry("rows_added", (long) removed)
                .containsEntry("rows_removed", 0L)
                .containsEntry(
                        "rows_checked", count("SELECT count(*) FROM lending_loan_daily_snapshots WHERE tenant_id = ?"));
        assertThat(report.get("finished_at")).isNotNull();
        StoredNights.markWholeBook(context, t.tenantId());
        assertThat(StoredNights.work(context, t.tenantId()))
                .as("a book is rewritten once")
                .isZero();
    }
}
