package com.rincoltech.bms.core.ai;

import java.util.UUID;

/**
 * The one way to reach a language model (ADR-037). A call runs for the bound tenant and is
 * answered in one of two ways: an answer, or a fallback with a closed
 * {@link Reason} so the caller can show its deterministic text (spec 5.7); a provider problem never
 * reaches the caller as an exception. Everything that can
 * refuse a call does so before any network call: the tenant switch, the platform allow-list, an
 * unconfigured provider, a request over the per call cap, a request that looks like it carries personal data, the daily token and cost caps of the
 * tenant and of the platform, and an open circuit breaker.
 *
 * <p>Call it outside a transaction: it opens its own short transactions to reserve the call
 * against the caps and to finish the log row, and the network call runs between them with no
 * database connection held. The caller must not pass anything but aggregates and aliases (spec 5.4);
 * the gateway never stores the text it is given, only its hash.
 */
public interface AiGateway {

    /**
     * @param purpose a lower case word for the log: {@code brief}, {@code question}, {@code evaluation}
     * @param askedBy the staff user who asked, for the log only and never sent; null for a job
     */
    default AiResult complete(String purpose, UUID askedBy, LlmClient.Request request) {
        return complete(purpose, askedBy, request, 0);
    }

    // JUSTIFICATION-A3: issue #1207 needs a per-purpose daily call limit held atomically with the reservation; only
    // here.

    /**
     * As {@link #complete(String, UUID, LlmClient.Request)}, with at most {@code callsPerDay} calls of this purpose
     * for the bound tenant in the last 24 hours (issue #1207, Tidy my names). Every call reserved counts, pending,
     * answered or failed; a refusal does not. The count is made under the reservation's advisory lock, in the same
     * transaction as the reservation insert, so two calls at once can never both take the last place. Over the limit
     * the call is refused before any network call with {@link Reason#PURPOSE_DAILY_LIMIT}.
     *
     * @param callsPerDay the limit; 0 for none
     */
    AiResult complete(String purpose, UUID askedBy, LlmClient.Request request, int callsPerDay);

    // JUSTIFICATION-A3: only the caller can judge an answer, and only the gateway owns the log and the alert (#1371).

    /**
     * Tells the gateway what the caller's own check made of an answer (issue #1371, ADR-211), so that a refusal leaves a
     * trace: the rule is kept on the call's row and logged, and the operators are told when a use is refused again and again.
     * Never throws. {@link CheckedCall} calls it for its callers. Call it outside a transaction.
     *
     * @param callId the call that gave the answer, or null when only the end of the request is told
     * @param used whether anything of the answer is shown
     * @param last false when the request is asked for once more: only a request that ended refused counts towards the
     *     operators' notice, however many calls it took (issue #1375)
     * @param refusedBy the rule that refused the answer or a part of it, a closed lower case word and never text of an
     *     answer; null when nothing was refused
     */
    void checked(String purpose, UUID callId, boolean used, String refusedBy, boolean last);

    // JUSTIFICATION-A3: issue #1148 charges Ask BMS's chain to these caps; the two calls and their type belong here.

    /**
     * Holds one call that another chain makes (Ask BMS's providers, for a question about figures, issue #1148, ADR-176)
     * against the bound tenant's daily caps, so it counts in {@code ai_calls} and on the caps as a call of {@link #complete}
     * does. The switch and the allow-list are checked first and leave no row; then one reservation, the request's estimate
     * and its max tokens at the gateway's prices, refused (and logged) over a cap. Call it outside a transaction, before the
     * network call, and finish the row with {@link #settle}.
     *
     * @param model the other chain's model, for the row only
     */
    Charge charge(String purpose, UUID askedBy, String model, LlmClient.Request request);

    /**
     * Finishes a charged call. With the provider's counts the row holds them and their cost; with -1 for either the
     * reservation stays counted, since the request may have been billed. {@code sent} false gives the reservation back:
     * the other chain refused the call before it left.
     */
    void settle(Charge charge, boolean sent, boolean answered, int inputTokens, int outputTokens);

    /**
     * @param callId the {@code ai_calls} row; null when nothing was logged
     * @param refused null when the call is held and may go ahead
     * @param estimatedInputTokens what the reservation holds for the input, counted when an answer reports no usage
     * @param maxTokens what the reservation holds for the output
     */
    record Charge(UUID callId, Reason refused, long estimatedInputTokens, int maxTokens) {

        public static Charge refused(Reason reason, UUID callId) {
            return new Charge(callId, reason, 0, 0);
        }

        public boolean held() {
            return refused == null && callId != null;
        }
    }

    /** Why a call did not produce an answer. The names are the values stored in {@code ai_calls.reason}. */
    enum Reason {
        NOT_ENABLED("not_enabled"),
        NOT_ALLOWED("not_allowed"),
        PROVIDER_OFF("provider_off"),
        INPUT_TOO_LARGE("input_too_large"),
        /** The text held something that looks like personal data (digits, an email, a phone, an ID number). */
        INPUT_REFUSED("input_refused"),
        /** Our own failure, not the provider's (for example the database): nothing was sent. */
        INTERNAL_ERROR("internal_error"),
        TENANT_TOKEN_CAP("tenant_token_cap"),
        TENANT_COST_CAP("tenant_cost_cap"),
        PLATFORM_TOKEN_CAP("platform_token_cap"),
        PLATFORM_COST_CAP("platform_cost_cap"),
        /** The caller's own daily limit of calls of one purpose (issue #1207) was reached. */
        PURPOSE_DAILY_LIMIT("purpose_daily_limit"),
        BREAKER_OPEN("breaker_open"),
        TIMEOUT("timeout"),
        NETWORK("network"),
        RATE_LIMITED("rate_limited"),
        PROVIDER_ERROR("provider_error"),
        AUTH_ERROR("auth_error"),
        BAD_RESPONSE("bad_response"),
        /** The answer stopped at the token limit (issue #1363): paid for, never handed over as an answer. */
        CUT_SHORT("cut_short"),
        BAD_REQUEST("bad_request");

        private final String code;

        Reason(String code) {
            this.code = code;
        }

        public String code() {
            return code;
        }

        /**
         * True when the provider turned the request itself down (its shape or the key, issue #1363): no answer was made
         * and nothing was billed, so the call holds nothing against the caps, is no verdict on the day or week it was
         * for, and is asked again on a later run.
         */
        public boolean rejected() {
            return this == BAD_REQUEST || this == AUTH_ERROR;
        }
    }

    /**
     * @param text the model's answer; null for a fallback
     * @param reason null when the call was answered
     * @param callId the {@code ai_calls} row; null when nothing was logged (the feature is off)
     */
    record AiResult(String text, int inputTokens, int outputTokens, String finishReason, Reason reason, UUID callId) {

        public boolean answered() {
            return reason == null;
        }

        public static AiResult fallback(Reason reason, UUID callId) {
            return new AiResult(null, 0, 0, null, reason, callId);
        }

        @Override
        public String toString() {
            return "AiResult[answered=" + answered() + ", reason=" + reason + ", inputTokens=" + inputTokens
                    + ", outputTokens=" + outputTokens + "]";
        }
    }
}
