package com.rincoltech.bms.core.ai;

import java.util.List;
import tools.jackson.databind.JsonNode;

/**
 * The port to a model that may look things up (issue #1393, ADR-219). {@link LlmClient} carries one question and one answer; here
 * the model answers with calls to the lookups it was offered, the caller runs them and sends back what they found, and so on until
 * it answers. The port knows nothing of tenants or allowances, which {@link AssistantQuestions} owns, and prints no text: a request
 * or a reply in a log line shows its size only.
 */
public interface AssistantModel {

    boolean available();

    String model();

    /**
     * One turn. The budget covers it whole, with at most one more try when the provider is busy.
     *
     * @param seconds the most time it may take
     */
    Reply turn(Request request, int seconds) throws LlmException;

    /** A lookup the model may ask for. {@code inputSchema} is a JSON Schema as text; the caller still checks every input. */
    record Lookup(String name, String description, String inputSchema) {}

    /**
     * What is sent. The instructions, the lookups and the schema are the same text on every call of every business, so the
     * provider's prompt cache serves them; everything that varies is in {@code messages}, the oldest first.
     *
     * @param schema the JSON Schema of the final answer
     */
    record Request(String instructions, List<Lookup> lookups, String schema, List<Message> messages, int maxTokens) {

        public Request {
            lookups = List.copyOf(lookups);
            messages = List.copyOf(messages);
        }

        /** Everything the caller put in this one conversation, for the input screen and the size. */
        public List<String> texts() {
            return messages.stream().flatMap(m -> m.texts().stream()).toList();
        }

        @Override
        public String toString() {
            return "Request[messages=" + messages.size() + "]";
        }
    }

    /**
     * One message: the person's side ({@code said} or {@code found}), or a {@link Reply} handed back unchanged, as the provider
     * requires of a conversation that goes on.
     */
    record Message(String said, List<Found> found, Reply reply) {

        public static Message said(String text) {
            return new Message(text, List.of(), null);
        }

        public static Message found(List<Found> found) {
            return new Message(null, List.copyOf(found), null);
        }

        public static Message reply(Reply reply) {
            return new Message(null, List.of(), reply);
        }

        List<String> texts() {
            return said != null
                    ? List.of(said)
                    : found.stream().map(Found::text).toList();
        }

        @Override
        public String toString() {
            return "Message[found=" + found.size() + "]";
        }
    }

    /** What one call found, or why it could not run ({@code failed}). */
    record Found(String callId, String text, boolean failed) {

        @Override
        public String toString() {
            return "Found[chars=" + text.length() + "]";
        }
    }

    record Call(String id, String name, JsonNode input) {

        @Override
        public String toString() {
            return "Call[" + name + "]";
        }
    }

    /**
     * @param calls the lookups asked for; empty when {@code answer} is the final answer
     * @param cutShort it stopped at the token limit
     * @param declined the provider's safety check declined it
     * @param content the provider's own content, to hand back unchanged
     */
    record Reply(List<Call> calls, String answer, boolean cutShort, boolean declined, JsonNode content, Usage usage) {

        @Override
        public String toString() {
            return "Reply[calls=" + calls.size() + ", usage=" + usage + "]";
        }
    }

    /** @param input tokens read at the full price; those served from or written to the prompt cache are apart */
    record Usage(int input, int cacheRead, int cacheWrite, int output) {

        public long tokens() {
            return (long) input + cacheRead + cacheWrite + output;
        }
    }
}
