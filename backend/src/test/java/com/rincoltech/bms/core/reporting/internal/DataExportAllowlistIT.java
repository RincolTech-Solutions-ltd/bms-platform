package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The weekly copy to an Owner whose address the platform's configuration refuses (ADR-187), as on staging from 8
 * November 2026, where {@code BMS_MAIL_ALLOWLIST} was empty and every week ended a tick later as {@code email_failed}:
 * here the list names one other domain. The week ends in the same tick its workbook is ready, as failed with the real
 * code {@code not_on_staging_allowlist}; nothing is written to the outbox; the log names the code and never the
 * address; and the card shows it as the last weekly copy. Every name is fabricated.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.notifications.mail.allowlist=@allowed.example.test"
        })
@ExtendWith(OutputCaptureExtension.class)
class DataExportAllowlistIT extends ReportsItSupport {

    @Autowired
    DataExportWeekly weekly;

    @Test
    void anOwnerOffTheAllowListEndsTheWeekAtOnceWithTheRealReasonAndNothingInTheOutbox(CapturedOutput output)
            throws Exception {
        TestDatabase.Fixture t = TestDatabase.tenant("dxa", false, true);
        UUID owner = DataExportIT.owner(t);
        String email = DataExportIT.ownerEmail(t);
        weekly.tick();
        drain();
        weekly.tick();

        assertThat(TestDatabase.owner()
                        .sql("SELECT status || ' ' || reason || ' ' || coalesce(attached::text, 'none')"
                                + " FROM data_export_weekly WHERE tenant_id = ?")
                        .param(t.tenantId())
                        .query(String.class)
                        .single())
                .as("failed in the tick the workbook was ready, with the code the outbox would have recorded")
                .isEqualTo("failed not_on_staging_allowlist none");
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM notification_outbox WHERE recipient = ?")
                        .param(email)
                        .query(Long.class)
                        .single())
                .as("no row is written for an address that would only be refused")
                .isZero();
        assertThat(output.getOut() + output.getErr())
                .contains("weekly data export email not sent")
                .contains("reason=not_on_staging_allowlist")
                .doesNotContain(email);

        JsonNode last = call(HttpMethod.GET, "/api/v1/data-export", t, owner, DataExportIT.PERM)
                .getBody()
                .get("last_weekly");
        assertThat(last.get("status").asString()).isEqualTo("failed");
        assertThat(last.get("reason").asString()).isEqualTo("not_on_staging_allowlist");
    }
}
