package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.AiGateway;
import com.rincoltech.bms.core.ai.AiSettings;
import com.rincoltech.bms.core.ai.LlmClient;
import java.util.UUID;
import org.springframework.stereotype.Service;

/**
 * {@link LlmClient.Caps} over the gateway's charge and the tenant's settings (issue #1148, ADR-176), so Ask BMS's chain is
 * held to the AI assistant's caps through the neutral port alone. A hold carries the charge's fields and its reason as the
 * {@code ai_calls.reason} code, and is turned back into the gateway's charge to settle.
 */
@Service
class AiCaps implements LlmClient.Caps {

    private final AiGateway gateway;
    private final AiSettings settings;

    AiCaps(AiGateway gateway, AiSettings settings) {
        this.gateway = gateway;
        this.settings = settings;
    }

    @Override
    public String refusal() {
        if (!settings.active()) {
            return "ai_off";
        }
        AiSettings.Status status = settings.status();
        if (status.acknowledgedAt() == null) {
            return "not_acknowledged";
        }
        if (status.tokensUsedToday() >= status.dailyTokenCap()
                || status.costUsedTodayMicro() >= status.dailyCostCapMicro()) {
            return "daily_cap";
        }
        return null;
    }

    @Override
    public Hold hold(String purpose, UUID askedBy, String model, LlmClient.Request request) {
        AiGateway.Charge charge = gateway.charge(purpose, askedBy, model, request);
        return new Hold(
                charge.callId(),
                charge.refused() == null ? null : charge.refused().code(),
                charge.estimatedInputTokens(),
                charge.maxTokens());
    }

    @Override
    public void settle(Hold hold, boolean sent, boolean answered, int inputTokens, int outputTokens) {
        if (hold == null || !hold.held()) {
            return;
        }
        gateway.settle(
                new AiGateway.Charge(hold.callId(), null, hold.estimatedInputTokens(), hold.maxTokens()),
                sent,
                answered,
                inputTokens,
                outputTokens);
    }
}
