package com.rincoltech.bms.retail.cashbook.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * Review of #1057 (ADR-152): an advance and a repayment sent without an offline block hash as they did before the block was
 * added, so a key stored before the deploy still replays. The hasher writes nulls; the block alone is left out when absent.
 * Fabricated ids.
 */
class OfflineAdvanceKeyShapeTest {

    private static final JsonMapper MAPPER = JsonMapper.builder().build();
    private static final UUID ID = UUID.fromString("00000000-0000-4000-8000-0000000000c1");

    @Test
    void NFR_OFF_14_anAdvanceAndARepaymentWithoutAnOfflineBlockHashAsBefore() {
        String advance = MAPPER.writeValueAsString(
                new CashbookApi.AdvanceRequest(ID, null, ID, null, 5_000L, null, null, null, null).forKey());
        String repayment = MAPPER.writeValueAsString(
                new CashbookApi.RepaymentRequest(ID, 1_000L, "cash", null, null, null).forKey());
        // ADR-154: nor does the advance's temporary id when absent.
        assertThat(advance)
                .doesNotContain("offline")
                .doesNotContain("clientRef")
                .contains("dateReason");
        assertThat(repayment).doesNotContain("offline").contains("dateReason");
    }

    @Test
    void anExpenseSentWithoutPaidFromHashesAsBeforeIssue1134() {
        String old = MAPPER.writeValueAsString(
                new CashbookApi.ExpenseRequest(ID, null, ID, ID, null, 900L, null, null, null, null, null).forKey());
        String bank = MAPPER.writeValueAsString(
                new CashbookApi.ExpenseRequest(ID, null, ID, ID, null, 900L, null, null, null, null, "bank").forKey());
        assertThat(old).doesNotContain("paidFrom").contains("dateReason");
        assertThat(bank).contains("\"paidFrom\":\"bank\"");
    }
}
