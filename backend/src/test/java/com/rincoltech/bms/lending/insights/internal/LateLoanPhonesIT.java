package com.rincoltech.bms.lending.insights.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.jobs.TenantJobs;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.insights.internal.InsightsApi.TableResponse;
import com.rincoltech.bms.lending.seed.internal.LendingSeeder;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Issue #1405, ADR-218: a person who may call the borrowers of one branch of two is given the numbers of that branch's late
 * loans alone. The other branch's rows are there, with nothing in the phone column.
 */
class LateLoanPhonesIT extends IntegrationTest {

    @Autowired
    LendingSeeder seeder;

    @Autowired
    TenantJobs tenants;

    @Autowired
    InsightsTables tables;

    @Autowired
    BusinessClock clock;

    @Autowired
    PlatformTransactionManager transactionManager;

    // JUSTIFICATION-A3: the development headers give every permission one scope, so the rule per branch is tested here.
    @Test
    void theNumbersOfOneBranchAlone() {
        TestDatabase.Fixture t = TestDatabase.tenant("late-phones", true);
        seeder.seed(t.slug());
        // Read ten years on, when every running loan is late: a schedule's own days never change (a trigger holds
        // them).
        LocalDate then = clock.today(BusinessClock.DEFAULT_ZONE).plusYears(10);
        List<UUID> late = TestDatabase.owner()
                .sql("SELECT id FROM lending_loans WHERE tenant_id = ? AND status = 'active' ORDER BY id")
                .param(t.tenantId())
                .query(UUID.class)
                .list();
        assertThat(late).hasSizeGreaterThan(1);
        // The first in the second branch and the others in the head office.
        TestDatabase.owner()
                .sql("UPDATE lending_loans SET branch_id = CASE WHEN id = ? THEN ?::uuid ELSE ?::uuid END"
                        + " WHERE tenant_id = ? AND status = 'active'")
                .params(late.getFirst(), t.secondBranch(), t.headOffice(), t.tenantId())
                .update();

        TableResponse shown = read(t, then, t.secondBranch());
        int loan = at(shown, "loan_id");
        int phone = at(shown, "phone");
        Set<String> with = new HashSet<>();
        for (List<String> row : shown.rows()) {
            if (!row.get(phone).isEmpty()) {
                with.add(row.get(loan));
                assertThat(row.get(phone)).startsWith("+256");
            }
        }
        assertThat(shown.rows()).hasSizeGreaterThan(1);
        assertThat(with).containsExactly(late.getFirst().toString());

        // No branch allowed: no column at all.
        assertThat(read(t, then, UUID.randomUUID()).columns())
                .extracting(InsightsApi.Column::key)
                .doesNotContain("phone");
    }

    private TableResponse read(TestDatabase.Fixture t, LocalDate today, UUID mayCall) {
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        Scope everywhere = new Scope(today, today, today, null, null, null, "UGX");
        return tenants.callAsTenant(
                t.slug(),
                "lending",
                () -> tx.execute(s -> tables.withPhones(
                        tables.table("arrears", everywhere, Map.of(), BusinessClock.DEFAULT_ZONE, 200),
                        mayCall::equals)));
    }

    private static int at(TableResponse t, String key) {
        return t.columns().stream().map(InsightsApi.Column::key).toList().indexOf(key);
    }
}
