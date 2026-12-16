package com.rincoltech.bms.core.ai.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.rincoltech.bms.core.ai.AiGateway;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The neutral port Ask BMS's chain is held to the AI assistant's caps through (FR-AIA-11, issue #1148, ADR-176): the gate's
 * words, a charge turned into a hold carrying the {@code ai_calls.reason} code, and a hold settled as the same charge.
 */
class AiCapsTest {

    final AiGateway gateway = mock(AiGateway.class);
    final AiSettings settings = mock(AiSettings.class);
    final AiCaps caps = new AiCaps(gateway, settings);

    final UUID asker = UUID.fromString("00000000-0000-4000-8000-0000000000c2");
    final LlmClient.Request prompt = new LlmClient.Request(
            List.of(new LlmClient.Message("system", "rules"), new LlmClient.Message("user", "QUESTION: sales")),
            200,
            true);

    static AiSettings.Status status(boolean acknowledged, long tokensUsed, long costUsed) {
        return new AiSettings.Status(
                true,
                true,
                true,
                1000,
                1_000_000,
                "USD",
                tokensUsed,
                costUsed,
                acknowledged ? UUID.randomUUID() : null,
                acknowledged ? Instant.parse("2026-12-01T08:00:00Z") : null,
                acknowledged ? "v1" : null,
                1);
    }

    @Test
    void frAia11_theGateSaysWhyNothingMayBeAsked() {
        when(settings.active()).thenReturn(false);
        assertThat(caps.refusal()).isEqualTo("ai_off");

        when(settings.active()).thenReturn(true);
        when(settings.status()).thenReturn(status(false, 0, 0));
        assertThat(caps.refusal()).isEqualTo("not_acknowledged");

        when(settings.status()).thenReturn(status(true, 1000, 0));
        assertThat(caps.refusal()).isEqualTo("daily_cap");

        when(settings.status()).thenReturn(status(true, 0, 1_000_000));
        assertThat(caps.refusal()).isEqualTo("daily_cap");

        when(settings.status()).thenReturn(status(true, 999, 999_999));
        assertThat(caps.refusal()).isNull();
    }

    @Test
    void frAia11_aHeldChargeIsSettledAsTheSameCharge() {
        UUID row = UUID.randomUUID();
        when(gateway.charge("figure_question", asker, "test-gemini", prompt))
                .thenReturn(new AiGateway.Charge(row, null, 30, 200));

        LlmClient.Caps.Hold hold = caps.hold("figure_question", asker, "test-gemini", prompt);
        assertThat(hold.held()).isTrue();
        assertThat(hold.refused()).isNull();

        caps.settle(hold, true, true, 40, 12);
        verify(gateway).settle(new AiGateway.Charge(row, null, 30, 200), true, true, 40, 12);
    }

    @Test
    void frAia11_aRefusedChargeCarriesItsReasonCodeAndSettlesNothing() {
        when(gateway.charge(any(), any(), any(), any()))
                .thenReturn(AiGateway.Charge.refused(AiGateway.Reason.TENANT_COST_CAP, UUID.randomUUID()));

        LlmClient.Caps.Hold hold = caps.hold("figure_question", asker, "test-gemini", prompt);
        assertThat(hold.held()).isFalse();
        assertThat(hold.refused()).isEqualTo("tenant_cost_cap");

        caps.settle(hold, true, true, 40, 12);
        caps.settle(null, false, false, -1, -1);
        verify(gateway, never()).settle(any(), anyBoolean(), anyBoolean(), anyInt(), anyInt());
    }
}
