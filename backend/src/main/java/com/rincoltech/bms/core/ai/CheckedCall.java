package com.rincoltech.bms.core.ai;

import com.rincoltech.bms.core.ai.AiGateway.AiResult;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Function;

/**
 * A call whose answer the caller holds to its own rules (issue #1371, ADR-211): asks, checks, records which rule refused the
 * answer, and asks once more when it was refused. The second try is an ordinary call: it is held against every cap and the
 * purpose's own limit of calls a day, and when one of those refuses it the first refusal stands. There is never a third.
 */
public final class CheckedCall {

    /**
     * What a caller's check made of an answer.
     *
     * @param value what may be shown, or null when the whole answer is refused
     * @param refusedBy the rule that refused it, or refused a part of it: a closed lower case word such as {@code
     *     invented_number}, never anything the model wrote; null when nothing was refused
     */
    public record Verdict<T>(T value, String refusedBy) {

        public static <T> Verdict<T> of(T value) {
            return new Verdict<>(value, null);
        }

        public static <T> Verdict<T> refused(String rule) {
            return new Verdict<>(null, rule);
        }
    }

    /**
     * @param result the last answer that came back, or why there was none
     * @param value what may be shown, or null
     * @param refusedBy the rule that refused the last answer; null when it was kept whole or there was none
     */
    public record Asked<T>(AiResult result, T value, String refusedBy) {}

    private CheckedCall() {}

    /** @param check fails closed: it returns a refusal, never throws; the rest is as {@link AiGateway#complete} */
    public static <T> Asked<T> ask(
            AiGateway gateway,
            String purpose,
            UUID askedBy,
            LlmClient.Request request,
            int callsPerDay,
            Function<String, Verdict<T>> check) {
        AiResult first = gateway.complete(purpose, askedBy, request, callsPerDay);
        if (!first.answered()) {
            return new Asked<>(first, null, null);
        }
        Asked<T> asked = judged(gateway, purpose, first, check, false);
        if (asked.value() != null) {
            return asked;
        }
        AiResult second = gateway.complete(purpose, askedBy, again(request, asked.refusedBy()), callsPerDay);
        if (second.answered()) {
            return judged(gateway, purpose, second, check, true);
        }
        gateway.checked(purpose, null, false, asked.refusedBy(), true);
        return asked;
    }

    private static <T> Asked<T> judged(
            AiGateway gateway, String purpose, AiResult result, Function<String, Verdict<T>> check, boolean second) {
        Verdict<T> verdict = check.apply(result.text());
        boolean used = verdict.value() != null;
        gateway.checked(purpose, result.callId(), used, verdict.refusedBy(), used || second);
        return new Asked<>(result, verdict.value(), verdict.refusedBy());
    }

    /** The same request, its last message ending with the rule that refused the first answer and nothing of that answer. */
    static LlmClient.Request again(LlmClient.Request request, String rule) {
        List<LlmClient.Message> messages = new ArrayList<>(request.messages());
        LlmClient.Message last = messages.removeLast();
        messages.add(new LlmClient.Message(
                last.role(),
                last.content() + "\nAn earlier answer to this was refused by the rule: "
                        + rule.replace('_', ' ').toLowerCase(Locale.ROOT) + ". Answer again and keep to every rule.\n",
                last.imageDataUrl()));
        return new LlmClient.Request(messages, request.maxTokens(), request.json(), request.schema());
    }
}
