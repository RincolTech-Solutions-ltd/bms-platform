package com.rincoltech.bms.retail.stock.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.core.reporting.ReportFailure;
import java.util.Collections;
import org.junit.jupiter.api.Test;

/** The Export of My stock writes a level whole or ends {@code report_too_large} (issue #1243, ADR-196; review of #1280). */
class StockExportLimitTest {

    @Test
    void aLevelUpToTheLimitIsWrittenAndOnePastItEndsTheRun() {
        assertThat(StockExport.whole(Collections.nCopies(StockExport.GROUPS, "group")))
                .hasSize(StockExport.GROUPS);
        assertThatThrownBy(() -> StockExport.whole(Collections.nCopies(StockExport.GROUPS + 1, "group")))
                .isInstanceOf(ReportFailure.class)
                .satisfies(e -> assertThat(((ReportFailure) e).code()).isEqualTo("report_too_large"));
    }
}
