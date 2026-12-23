package com.rincoltech.bms.core.ai.internal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.rincoltech.bms.core.ai.AssistantModel.Found;
import com.rincoltech.bms.core.ai.AssistantModel.Lookup;
import com.rincoltech.bms.core.ai.AssistantModel.Message;
import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import com.rincoltech.bms.core.ai.LlmException;
import com.rincoltech.bms.core.ai.LlmException.Kind;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** The native adapter against a local server (issue #1393, ADR-220): what is sent, what is read, and what is never kept. */
class MessagesClientTest {

    private static final String KEY = "test-key-never-shown";
    private static final String ANSWER = """
        {"content": [{"type": "thinking", "thinking": "", "signature": "s"},
          {"type": "tool_use", "id": "t1", "name": "late_loans", "input": {"limit": 3}}],
         "stop_reason": "tool_use",
         "usage": {"input_tokens": 12, "cache_read_input_tokens": 5000, "cache_creation_input_tokens": 7, "output_tokens": 30}}
        """;

    private final JsonMapper mapper = JsonMapper.builder().build();
    private final List<String> bodies = new ArrayList<>();
    private final List<Map<String, List<String>>> headers = new ArrayList<>();
    private final List<Object[]> answers = new ArrayList<>();
    private HttpServer server;
    private MessagesClient client;

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/v1/messages", x -> {
            bodies.add(new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            headers.add(Map.copyOf(x.getRequestHeaders()));
            Object[] a = answers.size() > 1 ? answers.removeFirst() : answers.getFirst();
            byte[] body = ((String) a[1]).getBytes(StandardCharsets.UTF_8);
            if ((int) a[0] == 302) {
                x.getResponseHeaders().add("Location", "/v1/elsewhere");
            }
            x.sendResponseHeaders((int) a[0], body.length == 0 ? -1 : body.length);
            x.getResponseBody().write(body);
            x.close();
        });
        server.start();
        client = new MessagesClient(
                "http://127.0.0.1:" + server.getAddress().getPort() + "/v1/", KEY, " test-model ", "low", mapper);
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private static Request request(Message... messages) {
        return new Request(
                "Fixed instructions.",
                List.of(new Lookup("late_loans", "Late loans.", "{\"type\": \"object\", \"properties\": {}}")),
                "{\"type\": \"object\"}",
                List.of(messages),
                3000);
    }

    @Test
    void frAia20_theFixedPartIsCachedAndTheReplyGoesBackUnchanged() throws Exception {
        answers.add(new Object[] {200, ANSWER});
        Reply first = client.turn(request(Message.said("The question: who is late")), 5);
        assertThat(first.calls()).singleElement().satisfies(c -> {
            assertThat(c.name()).isEqualTo("late_loans");
            assertThat(c.input().path("limit").asInt(0)).isEqualTo(3);
        });
        assertThat(first.usage().tokens()).isEqualTo(5049);

        client.turn(
                request(
                        Message.said("The question: who is late"),
                        Message.reply(first),
                        Message.found(List.of(
                                new Found("t1", "a1: 3 loans are late.", false), new Found("t2", "No.", true)))),
                5);

        JsonNode one = mapper.readTree(bodies.get(0));
        JsonNode two = mapper.readTree(bodies.get(1));
        assertThat(one.path("model").asString("")).isEqualTo("test-model");
        assertThat(one.path("max_tokens").asInt(0)).isEqualTo(3000);
        assertThat(one.path("output_config").path("effort").asString("")).isEqualTo("low");
        assertThat(one.path("output_config").path("format").path("type").asString(""))
                .isEqualTo("json_schema");
        assertThat(one.path("system").path(0).path("cache_control").path("type").asString(""))
                .isEqualTo("ephemeral");
        assertThat(one.has("temperature")).isFalse();
        // Byte for byte the same up to the messages, or the prompt cache would never be read.
        assertThat(bodies.get(1))
                .startsWith(bodies.get(0).substring(0, bodies.get(0).indexOf("\"messages\"")));
        assertThat(two.path("messages").path(1).path("role").asString("")).isEqualTo("assistant");
        assertThat(two.path("messages").path(1).path("content"))
                .isEqualTo(mapper.readTree(ANSWER).path("content"));
        assertThat(two.path("messages").path(2).path("content")).hasSize(2);
        assertThat(two.path("messages")
                        .path(2)
                        .path("content")
                        .path(1)
                        .path("is_error")
                        .asBoolean(false))
                .isTrue();
        assertThat(headers.getFirst().get("X-api-key")).containsExactly(KEY);
        assertThat(headers.getFirst().get("Anthropic-version")).containsExactly(MessagesClient.VERSION);
    }

    @Test
    void frAia20_aBusyProviderIsTriedOnceMoreAndARejectedRequestIsNot() throws Exception {
        answers.add(new Object[] {529, "{}"});
        answers.add(new Object[] {200, ANSWER});
        assertThat(client.turn(request(Message.said("x")), 10).calls()).hasSize(1);
        assertThat(bodies).hasSize(2);

        answers.clear();
        answers.add(new Object[] {400, "{\"error\": {\"message\": \"" + KEY + " and the question\"}}"});
        LlmException e = catchThrowableOfType(LlmException.class, () -> client.turn(request(Message.said("x")), 10));
        assertThat(e.kind()).isEqualTo(Kind.BAD_REQUEST);
        assertThat(bodies).hasSize(3);
        assertThat(e.toString()).doesNotContain(KEY).doesNotContain("question");
        assertThat(client.toString()).doesNotContain(KEY);
    }

    @Test
    void frAia20_whatCannotBeReadIsAnAnswerToNobody() {
        for (Object[] a : List.of(
                new Object[] {200, "not json"},
                new Object[] {200, "{\"usage\": {\"input_tokens\": 4, \"output_tokens\": 2}}"},
                new Object[] {302, ""})) {
            answers.clear();
            answers.add(a);
            LlmException e = catchThrowableOfType(LlmException.class, () -> client.turn(request(Message.said("x")), 5));
            assertThat(e.kind()).isEqualTo(Kind.BAD_RESPONSE);
        }
        answers.clear();
        answers.add(new Object[] {401, "{}"});
        assertThat(catchThrowableOfType(LlmException.class, () -> client.turn(request(Message.said("x")), 5))
                        .kind())
                .isEqualTo(Kind.AUTH);
    }

    @Test
    void frAia20_aReplyCutAtTheLimitOrDeclinedSaysSo() throws Exception {
        answers.add(
                new Object[] {200, ANSWER.replace("\"stop_reason\": \"tool_use\"", "\"stop_reason\": \"max_tokens\"")});
        Reply cut = client.turn(request(Message.said("x")), 5);
        assertThat(cut.cutShort()).isTrue();
        assertThat(cut.calls()).isEmpty();
        answers.clear();
        answers.add(new Object[] {200, "{\"content\": [], \"stop_reason\": \"refusal\", \"usage\": {}}"});
        assertThat(client.turn(request(Message.said("x")), 5).declined()).isTrue();
    }
}
