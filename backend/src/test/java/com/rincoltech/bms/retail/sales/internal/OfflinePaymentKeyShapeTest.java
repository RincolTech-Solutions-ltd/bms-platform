package com.rincoltech.bms.retail.sales.internal;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/**
 * Review of #1057 (ADR-152): the shape the Idempotency-Key hashes is unchanged for a payment sent without an offline block,
 * so a key stored before the deploy that added the block still replays instead of reading as reused. The hasher writes
 * nulls (spring.jackson default-property-inclusion: always); the block alone is left out when absent. Fabricated ids.
 */
class OfflinePaymentKeyShapeTest {

    private static final JsonMapper MAPPER = JsonMapper.builder().build();
    private static final UUID BRANCH = UUID.fromString("00000000-0000-4000-8000-0000000000b1");

    @Test
    void NFR_OFF_14_aSalePaymentWithoutAnOfflineBlockHashesAsBefore() {
        String json = MAPPER.writeValueAsString(
                new SalesApi.PaymentRequest(1_000L, "cash", LocalDate.of(2026, 12, 7), null).forKey());
        assertThat(json).doesNotContain("offline").contains("paidOn");
    }

    @Test
    void NFR_OFF_14_anAccountPaymentWithoutAnOfflineBlockHashesAsBefore() {
        String json = MAPPER.writeValueAsString(
                new AccountsApi.PaymentRequest(BRANCH, 1_000L, "cash", null, null, null).forKey());
        assertThat(json).doesNotContain("offline").contains("allocations");
    }
}
