package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.AssistantModel;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.LlmClientFactory;
import com.rincoltech.bms.core.ai.LlmException;
import com.rincoltech.bms.core.ai.LlmException.Kind;
import com.rincoltech.bms.core.ai.RecordingLlmClient;
import com.rincoltech.bms.core.ai.ScriptedAssistantModel;
import com.rincoltech.bms.kernel.BusinessClock;
import java.net.URI;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import tools.jackson.databind.ObjectMapper;

/**
 * Chooses the language model client (ADR-037, chapter 9 section 9.8). The default is none: with the
 * provider unset, {@code off}, or {@code openai_compatible} but missing its base URL, key or model
 * (or holding a key or URL of the wrong shape), the client answers "unavailable" and the gateway falls
 * back, so a staging host without a key never calls out and startup never fails on it. The
 * {@code recording} stub exists only in the dev and test profiles; asked for anywhere else, startup
 * fails, because a stub answering for a real tenant would be worse than no answer. A base URL must be
 * https, except a loopback address in the dev and test profiles (the adapter's own tests).
 */
@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties({AiProperties.class, AskProperties.class})
class AiConfiguration {

    private static final Logger log = LoggerFactory.getLogger(AiConfiguration.class);

    @Bean
    LlmClient llmClient(AiProperties properties, Environment environment, ObjectMapper mapper) {
        boolean devOrTest = environment.acceptsProfiles(Profiles.of("dev", "test"));
        switch (properties.provider()) {
            case AiProperties.OFF:
                return new UnavailableLlmClient();
            case AiProperties.RECORDING:
                if (!devOrTest) {
                    throw new IllegalStateException(
                            "BMS_AI_PROVIDER=recording is only allowed in the dev and test profiles");
                }
                return new RecordingLlmClient(blank(properties.model()) ? "recording-model" : properties.model());
            case AiProperties.OPENAI_COMPATIBLE:
                return adapter(properties, devOrTest, mapper);
            default:
                throw new IllegalStateException("bms.ai.provider must be off, openai_compatible or recording");
        }
    }

    private static LlmClient adapter(AiProperties p, boolean devOrTest, ObjectMapper mapper) {
        if (blank(p.baseUrl()) || blank(p.apiKey()) || blank(p.model())) {
            log.warn(
                    "AI provider off: BMS_AI_BASE_URL, BMS_AI_API_KEY and BMS_AI_MODEL must all be set (values not logged)");
            return new UnavailableLlmClient();
        }
        LlmClient client = OpenAiCompatibleFactory.build(
                        p.baseUrl(),
                        p.apiKey(),
                        p.model(),
                        Duration.ofSeconds(p.budgetSeconds()),
                        null,
                        p.schemaOnly(),
                        devOrTest,
                        mapper)
                .orElseGet(UnavailableLlmClient::new);
        if (client.available()) {
            log.info(
                    "AI provider on: model={} request shape={} thinking tokens={}",
                    client.model(),
                    p.schemaOnly() ? "schema only" : "usual",
                    p.thinkingTokens());
        }
        return client;
    }

    /**
     * The model of the assistant that looks things up (ADR-216): the same provider switch, endpoint, key and checks, over the
     * native Messages API. Only {@link AiProperties#SCHEMA_ONLY_HOST} speaks it; any other endpoint leaves the assistant off.
     */
    @Bean
    AssistantModel assistantModel(AiProperties p, AskProperties ask, ObjectMapper mapper) {
        String model = ask.model() == null ? p.model() : ask.model();
        if (p.provider().equals(AiProperties.RECORDING)) {
            return new ScriptedAssistantModel(blank(model) ? "recording-model" : model);
        }
        boolean on = p.provider().equals(AiProperties.OPENAI_COMPATIBLE)
                && p.schemaOnly()
                && !blank(p.apiKey())
                && !blank(model)
                && wellFormedKey(p.apiKey())
                && acceptableBaseUrl(p.baseUrl(), false);
        if (!on) {
            return new UnavailableAssistantModel();
        }
        log.info("AI assistant lookups on: model={} effort={}", model.strip(), ask.effort());
        return new MessagesClient(p.baseUrl(), p.apiKey(), model, ask.effort(), mapper);
    }

    static final class UnavailableAssistantModel implements AssistantModel {

        @Override
        public boolean available() {
            return false;
        }

        @Override
        public String model() {
            return "none";
        }

        @Override
        public Reply turn(Request request, int seconds) throws LlmException {
            throw new LlmException(Kind.UNAVAILABLE, 0, 0);
        }
    }

    /** The same adapter and checks for a caller with its own providers (Ask BMS, ADR-096). */
    @Bean
    LlmClientFactory llmClientFactory(Environment environment, ObjectMapper mapper) {
        return new OpenAiCompatibleFactory(environment.acceptsProfiles(Profiles.of("dev", "test")), mapper);
    }

    /** One breaker for the process: five failures in a row open it for 60 seconds (spec 5.7). */
    @Bean
    CircuitBreaker aiCircuitBreaker(BusinessClock clock) {
        return new CircuitBreaker(5, Duration.ofSeconds(60), clock::now);
    }

    static boolean wellFormedKey(String key) {
        return key.chars().noneMatch(c -> Character.isWhitespace(c) || Character.isISOControl(c));
    }

    static boolean acceptableBaseUrl(String baseUrl, boolean devOrTest) {
        URI uri;
        try {
            uri = URI.create(baseUrl.strip());
        } catch (IllegalArgumentException e) {
            return false;
        }
        if (uri.getHost() == null || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null) {
            return false;
        }
        if ("https".equalsIgnoreCase(uri.getScheme())) {
            return true;
        }
        return devOrTest && "http".equalsIgnoreCase(uri.getScheme()) && loopback(uri.getHost());
    }

    private static boolean loopback(String host) {
        // Literal names only: no DNS lookup decides whether a plain http URL is acceptable.
        return host.equals("localhost") || host.equals("[::1]") || host.matches("^127(\\.\\d{1,3}){3}$");
    }

    private static boolean blank(String s) {
        return s == null || s.isBlank();
    }

    /** No provider: the gateway sees {@code available() == false} and never calls it. */
    static final class UnavailableLlmClient implements LlmClient {

        @Override
        public boolean available() {
            return false;
        }

        @Override
        public String model() {
            return "none";
        }

        @Override
        public Result complete(Request request) throws LlmException {
            throw new LlmException(Kind.UNAVAILABLE, 0, 0);
        }
    }
}
