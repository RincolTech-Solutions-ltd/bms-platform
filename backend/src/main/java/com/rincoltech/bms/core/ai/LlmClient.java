package com.rincoltech.bms.core.ai;

import java.util.List;
import java.util.UUID;

/**
 * The port to a chat-completion model (chapter 12 section 12.4.5). A client sends one request and
 * returns one answer, or throws {@link LlmException}; it knows nothing of tenants, caps, the
 * breaker or the call log, which the {@link AiGateway} owns. The model name is the client's
 * configuration, not part of a request, so swapping it is a configuration change only. No type
 * here prints message text: a request or an answer in a log line shows its size only.
 */
public interface LlmClient {

    /** True when this client can reach a provider: a configured adapter or a recording stub. */
    boolean available();

    /** The model name calls are made with, for the call log. */
    String model();

    /** One request, one answer. Retries on 429 and 5xx and the total budget are the adapter's. */
    Result complete(Request request) throws LlmException;

    /**
     * {@code role} is {@code system} or {@code user}. A user message may carry one picture as a {@code data:} URL of a
     * JPEG, PNG or WebP (the setup helper's photo of a list, ADR-102); never a link, so a provider is never asked to fetch
     * anything.
     */
    record Message(String role, String content, String imageDataUrl) {

        private static final java.util.regex.Pattern DATA_URL =
                java.util.regex.Pattern.compile("^data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$");

        public Message(String role, String content) {
            this(role, content, null);
        }

        public Message {
            if (!"system".equals(role) && !"user".equals(role)) {
                throw new IllegalArgumentException("role must be system or user");
            }
            if (content == null || content.isBlank()) {
                throw new IllegalArgumentException("content must not be blank");
            }
            if (imageDataUrl != null
                    && (!"user".equals(role) || !DATA_URL.matcher(imageDataUrl).matches())) {
                throw new IllegalArgumentException(
                        "a picture is a base64 data URL of a JPEG, PNG or WebP on a user message");
            }
        }

        @Override
        public String toString() {
            return "Message[role=" + role + ", chars=" + content.length()
                    + (imageDataUrl == null ? "" : ", picture=" + imageDataUrl.length()) + "]";
        }
    }

    /**
     * @param maxTokens the most output tokens the model may produce; always sent (spec 5.7)
     * @param json ask for a JSON object as the answer ({@code response_format})
     * @param schema the JSON Schema of that object, as JSON text, or null. Only a provider that takes nothing but a schema
     *     is sent it (ADR-209); every other request is the same with or without it. Every object in it names all its
     *     properties as required and allows no others. The answer is still checked by the caller.
     */
    record Request(List<Message> messages, int maxTokens, boolean json, String schema) {

        public Request(List<Message> messages, int maxTokens, boolean json) {
            this(messages, maxTokens, json, null);
        }

        public Request {
            if (messages == null || messages.isEmpty()) {
                throw new IllegalArgumentException("a request needs at least one message");
            }
            if (maxTokens < 1) {
                throw new IllegalArgumentException("maxTokens must be at least 1");
            }
            messages = List.copyOf(messages);
        }

        /** The characters of every message, for the input-size estimate. */
        public int characters() {
            return messages.stream().mapToInt(m -> m.content().length()).sum();
        }

        @Override
        public String toString() {
            return "Request[messages=" + messages.size() + ", chars=" + characters() + ", maxTokens=" + maxTokens
                    + ", json=" + json + "]";
        }
    }

    // JUSTIFICATION-A3: the #1174 CI note asks for the caps charge on the neutral port core.help may use (ADR-176).

    /**
     * The AI assistant's gate and daily caps for a call that another chain makes (Ask BMS's providers, for a question about
     * figures, issue #1148, ADR-176), so that chain counts in {@code ai_calls} and on the caps without reaching anything of
     * {@code core.ai} but this port. Implemented inside {@code core.ai} over {@link AiGateway} and {@link AiSettings}; it
     * sends nothing to any provider itself.
     */
    interface Caps {

        /**
         * Whether the bound tenant may ask now: null, or {@code ai_off} (the switch or the platform list),
         * {@code not_acknowledged} (no administrator read what is sent), or {@code daily_cap} (today's tokens or cost used).
         */
        String refusal();

        /**
         * Holds one call against the caps before it is made, as {@link AiGateway#charge} does. Call it outside a
         * transaction and finish it with {@link #settle}.
         *
         * @param model the other chain's model, for the row only
         */
        Hold hold(String purpose, UUID askedBy, String model, Request request);

        /** Finishes a held call, as {@link AiGateway#settle} does; nothing for a hold that was refused. */
        void settle(Hold hold, boolean sent, boolean answered, int inputTokens, int outputTokens);

        /**
         * @param callId the {@code ai_calls} row; null when nothing was logged
         * @param refused null when the call is held, else the {@code ai_calls.reason} code, for example
         *     {@code tenant_cost_cap}
         * @param estimatedInputTokens what the hold keeps for the input
         * @param maxTokens what the hold keeps for the output
         */
        record Hold(UUID callId, String refused, long estimatedInputTokens, int maxTokens) {

            public boolean held() {
                return refused == null && callId != null;
            }
        }
    }

    /**
     * @param finishReason the provider's value, for example {@code stop} or {@code length}
     * @param attempts the HTTP attempts it took, counting the first
     */
    record Result(String text, int inputTokens, int outputTokens, String finishReason, int attempts) {

        public Result(String text, int inputTokens, int outputTokens, String finishReason) {
            this(text, inputTokens, outputTokens, finishReason, 1);
        }

        @Override
        public String toString() {
            return "Result[chars=" + (text == null ? 0 : text.length()) + ", inputTokens=" + inputTokens
                    + ", outputTokens=" + outputTokens + ", finishReason=" + finishReason + "]";
        }
    }
}
