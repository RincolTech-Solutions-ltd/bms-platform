package com.rincoltech.bms.core.help;

/**
 * A few short lines written by the free tier models from figures a vertical hands over (issue #1144, ADR-170): the evening
 * report's "What to look at". The chain, keys, never-Claude guard and spend log are Ask BMS's (ADR-096): Gemini, then Groq,
 * then DeepSeek, each on its own host, every call reserved in {@code help_ask_spend} before it is made. The instructions go
 * first and unchanged on every call, so a provider that caches a repeated prefix (Gemini does it by itself) serves them from
 * its cache; the figures follow.
 *
 * <p>It reads nothing of the business: the caller decides that the figures may leave (the evening report's operator switch
 * and the owner's own choice), checks every number in the answer against the figures it sent, and keeps the lines it stores,
 * so a day is written once. It never throws for a provider problem: the reason comes back and the caller goes on without
 * lines. Not to be called inside a transaction: a provider may take its whole budget.
 */
public interface FigureNotes {

    /**
     * @param kind what the lines are for, for the log, for example {@code retail_evening}
     * @param instructions the system prompt, the same text on every call
     * @param figures the figures in words, the part that changes
     * @param maxTokens the most the model may write
     */
    record Request(String kind, String instructions, String figures, int maxTokens) {

        @Override
        public String toString() {
            return "Request[kind=" + kind + ", chars=" + (figures == null ? 0 : figures.length()) + "]";
        }
    }

    /**
     * The model's text, or why there is none: {@code no_provider} (none is configured) or {@code all_failed} (every provider
     * failed, was over its spend cap, or answered nothing).
     *
     * @param provider the provider that wrote it, or null
     */
    record Result(String text, String provider, String reason) {

        public static Result none(String reason) {
            return new Result(null, null, reason);
        }

        @Override
        public String toString() {
            return "Result[provider=" + provider + ", reason=" + reason + "]";
        }
    }

    /** True when a provider is configured, so {@link #write} can answer. */
    boolean available();

    Result write(Request request);
}
