package com.rincoltech.bms.core.help.internal;

import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.LlmException;
import com.rincoltech.bms.core.help.FigureNotes;
import com.rincoltech.bms.kernel.BusinessClock;
import java.time.Instant;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * {@link FigureNotes} over Ask BMS's chain (issue #1144, ADR-170): the providers cheapest first, each call reserved in the spend
 * log before it is made and settled after it, the next provider tried when one fails or answers nothing. The system message is
 * the caller's fixed instructions and comes first; the figures are the user message. Nothing is kept but the spend row; the log
 * line carries the provider and the reason, never text.
 */
@Service
class FigureNotesService implements FigureNotes {

    private static final Logger log = LoggerFactory.getLogger(FigureNotesService.class);

    private final AskProviders providers;
    private final AskProperties ask;
    private final AskStore spend;
    private final LlmClient.Caps caps;
    private final BusinessClock clock;

    FigureNotesService(
            AskProviders providers, AskProperties ask, AskStore spend, LlmClient.Caps caps, BusinessClock clock) {
        this.providers = providers;
        this.ask = ask;
        this.spend = spend;
        this.caps = caps;
        this.clock = clock;
    }

    @Override
    public boolean available() {
        return !providers.chain().isEmpty();
    }

    @Override
    public Result write(Request request) {
        return send(
                request.kind(),
                new LlmClient.Request(
                        List.of(
                                new LlmClient.Message("system", request.instructions()),
                                new LlmClient.Message("user", request.figures())),
                        request.maxTokens(),
                        false));
    }

    /** One prompt through the chain, cheapest provider first, each call reserved before it is made. */
    Result send(String kind, LlmClient.Request prompt) {
        return send(kind, prompt, null, null, text -> true);
    }

    // JUSTIFICATION-A3: the #1148 review asked for the caps charge and the in-loop check; both live in this one loop.

    /**
     * {@link #send(String, LlmClient.Request)} for {@link FigureQuestionsService} (issue #1148, ADR-176). With a {@code
     * charged} purpose each call is also held against the AI assistant's daily caps in {@code ai_calls} before it is made, and
     * a refusal there stops the chain ({@code daily_cap} or {@code ai_off}). An answer {@code usable} turns down counts as a
     * failed provider and the next is tried, so prose or a tool not offered from one provider does not end the question while
     * another is configured.
     */
    Result send(String kind, LlmClient.Request prompt, String charged, UUID askedBy, Predicate<String> usable) {
        if (providers.chain().isEmpty()) {
            return Result.none("no_provider");
        }
        long estimatedInput = Math.max(1, (prompt.characters() + 2L) / 3);
        for (AskProviders.Provider provider : providers.chain()) {
            LlmClient.Caps.Hold charge = null;
            if (charged != null) {
                charge = caps.hold(charged, askedBy, provider.client().model(), prompt);
                if (!charge.held()) {
                    String reason = refusal(charge.refused());
                    log.info("figure notes not charged kind={} reason={}", kind, reason);
                    return Result.none(reason);
                }
            }
            long reserved = provider.config().costMicro(estimatedInput, prompt.maxTokens());
            Optional<UUID> held;
            try {
                held = spend.reserve(
                        provider.name(),
                        provider.client().model(),
                        clock.now(),
                        reserved,
                        ask.costCurrency(),
                        "deepseek".equals(provider.name()) ? ask.deepseekMonthlyCostMicro() : null,
                        monthStart());
            } catch (RuntimeException e) {
                log.warn(
                        "figure notes spend not reserved kind={} error={}",
                        kind,
                        e.getClass().getSimpleName());
                settle(charge, false, false, -1, -1);
                return Result.none("all_failed");
            }
            if (held.isEmpty()) {
                settle(charge, false, false, -1, -1);
                continue;
            }
            LlmClient.Result result;
            try {
                result = provider.client().complete(prompt);
            } catch (LlmException e) {
                spend.settleFailed(held.get(), clock.now(), provider.config(), e, reserved);
                settle(charge, true, false, e.reportedInputTokens(), e.reportedOutputTokens());
                log.info(
                        "figure notes provider failed kind={} provider={} reason={}",
                        kind,
                        provider.name(),
                        e.kind().reason());
                continue;
            } catch (RuntimeException e) {
                // A bug of ours in the adapter; the type only, since a message can quote data. It may have been billed.
                settle(charge, true, false, -1, -1);
                log.error(
                        "figure notes provider failed kind={} provider={} error={}",
                        kind,
                        provider.name(),
                        e.getClass().getSimpleName());
                continue;
            }
            if (result.inputTokens() < 0 || result.outputTokens() < 0) {
                spend.settle(held.get(), clock.now(), 0, 0, reserved);
            } else {
                spend.settle(
                        held.get(),
                        clock.now(),
                        result.inputTokens(),
                        result.outputTokens(),
                        provider.config().costMicro(result.inputTokens(), result.outputTokens()));
            }
            boolean answered = result.text() != null && !result.text().isBlank();
            settle(charge, true, answered, result.inputTokens(), result.outputTokens());
            if (!answered) {
                continue;
            }
            if (!usable.test(result.text())) {
                log.info("figure notes answer not usable kind={} provider={}", kind, provider.name());
                continue;
            }
            log.info("figure notes written kind={} provider={}", kind, provider.name());
            return new Result(result.text(), provider.name(), null);
        }
        return Result.none("all_failed");
    }

    /**
     * Why the AI assistant's caps refused a charge (the {@code ai_calls.reason} code a {@link LlmClient.Caps.Hold} carries),
     * in the words of {@code FigureQuestions.Result}.
     */
    static String refusal(String reason) {
        if (reason == null) {
            return "all_failed";
        }
        return switch (reason) {
            case "not_enabled", "not_allowed" -> "ai_off";
            case "tenant_token_cap", "tenant_cost_cap" -> "daily_cap";
            case "platform_token_cap", "platform_cost_cap", "input_too_large" -> "daily_cap";
            default -> "all_failed";
        };
    }

    private void settle(LlmClient.Caps.Hold charge, boolean sent, boolean answered, int input, int output) {
        if (charge != null) {
            caps.settle(charge, sent, answered, input, output);
        }
    }

    private Instant monthStart() {
        return YearMonth.from(clock.now().atZone(ZoneOffset.UTC))
                .atDay(1)
                .atStartOfDay(ZoneOffset.UTC)
                .toInstant();
    }
}
