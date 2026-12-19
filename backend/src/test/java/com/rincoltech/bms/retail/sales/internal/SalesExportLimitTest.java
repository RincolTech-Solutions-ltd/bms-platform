package com.rincoltech.bms.retail.sales.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.reporting.ReportFailure;
import java.util.Collections;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The Export of All sales never writes a cut level (issue #1243, ADR-196; review of #1280): a level is read one row past the
 * limit, and a level that reaches it ends the run {@code report_too_large} instead of a table whose Total adds up only the
 * rows kept.
 */
class SalesExportLimitTest {

    @Test
    void aLevelUpToTheLimitIsWrittenWhole() {
        List<String> full = Collections.nCopies(SalesExport.GROUPS, "group");
        assertThat(SalesExport.whole(full)).hasSize(SalesExport.GROUPS);
    }

    @Test
    void aLevelPastTheLimitEndsTheRunTooLarge() {
        List<String> more = Collections.nCopies(SalesExport.GROUPS + 1, "group");
        assertThatThrownBy(() -> SalesExport.whole(more))
                .isInstanceOf(ReportFailure.class)
                .satisfies(e -> assertThat(((ReportFailure) e).code()).isEqualTo("report_too_large"));
    }
}
