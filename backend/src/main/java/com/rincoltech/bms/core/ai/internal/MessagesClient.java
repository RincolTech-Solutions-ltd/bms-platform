package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.AssistantModel;
import com.rincoltech.bms.core.ai.LlmException;
import com.rincoltech.bms.core.ai.LlmException.Kind;
import java.net.ConnectException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;

/**
 * {@link AssistantModel} over Anthropic's Messages API, {@code POST <base>/messages} (ADR-220, the native adapter ADR-209 left
 * open): lookups as client tools, the final answer held to a JSON Schema, and the prompt cache on the part that never changes. The
 * same guards as {@link OpenAiCompatibleClient}: one total budget, no redirect so the key cannot be forwarded, a size limit, and
 * nothing the provider says in an exception or a log line. A 429, a 529 or another 5xx is tried once more when there is time.
 */
final class MessagesClient implements AssistantModel {

    static final String VERSION = "2023-06-01";
    static final Duration PAUSE = Duration.ofMillis(700);

    private final URI endpoint;
    private final String apiKey;
    private final String model;
    private final String effort;
    private final HttpClient http;
    private final ObjectMapper mapper;

    MessagesClient(String baseUrl, String apiKey, String model, String effort, ObjectMapper mapper) {
        String base = baseUrl.strip().replaceAll("/+$", "");
        this.endpoint = URI.create(base + "/messages");
        this.apiKey = apiKey;
        this.model = model.strip();
        this.effort = effort;
        this.mapper = mapper;
        this.http = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();
    }

    @Override
    public boolean available() {
        return true;
    }

    @Override
    public String model() {
        return model;
    }

    @Override
    public Reply turn(Request request, int seconds) throws LlmException {
        byte[] body = body(request);
        long deadline = System.nanoTime() + Duration.ofSeconds(seconds).toNanos();
        for (int attempt = 1; ; attempt++) {
            try {
                return once(body, deadline, attempt);
            } catch (LlmException e) {
                boolean busy =
                        e.kind() == Kind.RATE_LIMITED || e.kind() == Kind.PROVIDER_ERROR || e.kind() == Kind.NETWORK;
                if (!busy || attempt > 1 || deadline - System.nanoTime() < PAUSE.toNanos() * 4) {
                    throw e;
                }
                try {
                    Thread.sleep(PAUSE);
                } catch (InterruptedException i) {
                    Thread.currentThread().interrupt();
                    throw new LlmException(Kind.TIMEOUT, 0, attempt);
                }
            }
        }
    }

    private Reply once(byte[] body, long deadline, int attempt) throws LlmException {
        Duration left = Duration.ofNanos(deadline - System.nanoTime());
        if (left.isNegative() || left.isZero()) {
            throw new LlmException(Kind.TIMEOUT, 0, attempt);
        }
        HttpRequest http = HttpRequest.newBuilder(endpoint)
                .timeout(left)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .header("anthropic-version", VERSION)
                .header("x-api-key", apiKey)
                .POST(HttpRequest.BodyPublishers.ofByteArray(body))
                .build();
        CompletableFuture<HttpResponse<byte[]>> future = this.http.sendAsync(
                http,
                HttpResponse.BodyHandlers.limiting(
                        HttpResponse.BodyHandlers.ofByteArray(), OpenAiCompatibleClient.MAX_BODY_BYTES));
        HttpResponse<byte[]> response;
        try {
            response = future.get(left.toNanos(), TimeUnit.NANOSECONDS);
        } catch (TimeoutException e) {
            future.cancel(true);
            throw new LlmException(Kind.TIMEOUT, 0, attempt);
        } catch (InterruptedException e) {
            future.cancel(true);
            Thread.currentThread().interrupt();
            throw new LlmException(Kind.TIMEOUT, 0, attempt);
        } catch (ExecutionException e) {
            // The cause's message can quote the URL; only its type is read.
            Throwable cause = e.getCause();
            boolean connect = cause instanceof HttpConnectTimeoutException || cause instanceof ConnectException;
            throw new LlmException(
                    !connect && cause instanceof java.net.http.HttpTimeoutException ? Kind.TIMEOUT : Kind.NETWORK,
                    0,
                    attempt);
        }
        int status = response.statusCode();
        if (status == 200) {
            return parse(response.body(), attempt);
        }
        throw new LlmException(
                status == 429
                        ? Kind.RATE_LIMITED
                        : status >= 500
                                ? Kind.PROVIDER_ERROR
                                : status == 401 || status == 403
                                        ? Kind.AUTH
                                        : status >= 400 ? Kind.BAD_REQUEST : Kind.BAD_RESPONSE,
                status,
                attempt);
    }

    /** The keys in a fixed order and every fixed text as written, so the cached part is the same bytes on every call. */
    byte[] body(Request request) {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("model", model);
        json.put("max_tokens", request.maxTokens());
        List<Object> tools = new ArrayList<>();
        for (Lookup l : request.lookups()) {
            Map<String, Object> tool = new LinkedHashMap<>();
            tool.put("name", l.name());
            tool.put("description", l.description());
            tool.put("input_schema", mapper.readTree(l.inputSchema()));
            tools.add(tool);
        }
        json.put("tools", tools);
        Map<String, Object> cached = new LinkedHashMap<>();
        cached.put("type", "ephemeral");
        Map<String, Object> system = new LinkedHashMap<>();
        system.put("type", "text");
        system.put("text", request.instructions());
        system.put("cache_control", cached);
        json.put("system", List.of(system));
        Map<String, Object> format = new LinkedHashMap<>();
        format.put("type", "json_schema");
        format.put("schema", mapper.readTree(request.schema()));
        Map<String, Object> output = new LinkedHashMap<>();
        if (effort != null) {
            output.put("effort", effort);
        }
        output.put("format", format);
        json.put("output_config", output);
        json.put("messages", request.messages().stream().map(this::message).toList());
        return mapper.writeValueAsString(json).getBytes(StandardCharsets.UTF_8);
    }

    private Map<String, Object> message(Message m) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (m.reply() != null) {
            out.put("role", "assistant");
            out.put("content", m.reply().content());
            return out;
        }
        out.put("role", "user");
        if (m.said() != null) {
            out.put("content", m.said());
            return out;
        }
        List<Object> results = new ArrayList<>();
        for (Found f : m.found()) {
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("type", "tool_result");
            r.put("tool_use_id", f.callId());
            r.put("content", f.text());
            if (f.failed()) {
                r.put("is_error", true);
            }
            results.add(r);
        }
        out.put("content", results);
        return out;
    }

    private Reply parse(byte[] bytes, int attempt) throws LlmException {
        Usage usage = null;
        try {
            JsonNode root = mapper.readTree(bytes);
            JsonNode u = root.path("usage");
            usage = new Usage(
                    u.path("input_tokens").asInt(0),
                    u.path("cache_read_input_tokens").asInt(0),
                    u.path("cache_creation_input_tokens").asInt(0),
                    u.path("output_tokens").asInt(0));
            JsonNode content = root.get("content");
            if (content == null || !content.isArray()) {
                throw new LlmException(Kind.BAD_RESPONSE, 200, attempt, usage.input(), usage.output());
            }
            List<Call> calls = new ArrayList<>();
            StringBuilder text = new StringBuilder();
            for (JsonNode block : (ArrayNode) content) {
                switch (block.path("type").asString("")) {
                    case "tool_use" ->
                        calls.add(new Call(
                                block.path("id").asString(""),
                                block.path("name").asString(""),
                                block.path("input")));
                    case "text" -> text.append(block.path("text").asString(""));
                    default -> {
                        // Thinking, and kinds that may come later: handed back with the content, never read.
                    }
                }
            }
            String stop = root.path("stop_reason").asString("");
            boolean cut = "max_tokens".equals(stop);
            return new Reply(
                    cut ? List.of() : List.copyOf(calls), text.toString(), cut, "refusal".equals(stop), content, usage);
        } catch (LlmException e) {
            throw e;
        } catch (RuntimeException e) {
            // Unparseable JSON: the parser's message can quote the text, so it is not kept.
            throw usage == null
                    ? new LlmException(Kind.BAD_RESPONSE, 200, attempt)
                    : new LlmException(Kind.BAD_RESPONSE, 200, attempt, usage.input(), usage.output());
        }
    }

    @Override
    public String toString() {
        return "MessagesClient[model=" + model + "]";
    }
}
