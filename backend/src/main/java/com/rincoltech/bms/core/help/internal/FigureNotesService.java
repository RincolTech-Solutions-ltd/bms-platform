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
    private final BusinessClock clock;

    FigureNotesService(AskProviders providers, AskProperties ask, AskStore spend, BusinessClock clock) {
        this.providers = providers;
        this.ask = ask;
        this.spend = spend;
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

    /**
     * One prompt through the chain, cheapest provider first, each call reserved before it is made; also the path of {@link
     * FigureQuestionsService} (issue #1148), whose prompt asks for a JSON object.
     */
    Result send(String kind, LlmClient.Request prompt) {
        if (providers.chain().isEmpty()) {
            return Result.none("no_provider");
        }
        long estimatedInput = Math.max(1, (prompt.characters() + 2L) / 3);
        for (AskProviders.Provider provider : providers.chain()) {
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
                return Result.none("all_failed");
            }
            if (held.isEmpty()) {
                continue;
            }
            LlmClient.Result result;
            try {
                result = provider.client().complete(prompt);
            } catch (LlmException e) {
                spend.settleFailed(held.get(), clock.now(), provider.config(), e, reserved);
                log.info(
                        "figure notes provider failed kind={} provider={} reason={}",
                        kind,
                        provider.name(),
                        e.kind().reason());
                continue;
            } catch (RuntimeException e) {
                // A bug of ours in the adapter; the type only, since a message can quote data. It may have been billed.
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
            if (result.text() == null || result.text().isBlank()) {
                continue;
            }
            log.info("figure notes written kind={} provider={}", kind, provider.name());
            return new Result(result.text(), provider.name(), null);
        }
        return Result.none("all_failed");
    }

    private Instant monthStart() {
        return YearMonth.from(clock.now().atZone(ZoneOffset.UTC))
                .atDay(1)
                .atStartOfDay(ZoneOffset.UTC)
                .toInstant();
    }
}
