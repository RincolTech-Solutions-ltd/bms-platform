package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.ai.LlmException;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Function;
import tools.jackson.databind.json.JsonMapper;

/**
 * Real answers of a real model, held to the application's own checks (issue #1371): the part of the evaluation of issue #232
 * that recorded answers cannot give. Each use of the assistant has a {@code *RealAnswersTest} beside its writer, which builds
 * the request the application would send for a made-up business and judges what comes back with the application's own check.
 * The request goes through the application's own adapter in the shape the gateway gives it.
 *
 * <p>It runs only when {@code BMS_AI_EVAL_KEY} is set, never in CI, and costs money:
 *
 * <ul>
 *   <li>{@code BMS_AI_EVAL_KEY} the key; {@code BMS_AI_EVAL_MODEL} and {@code BMS_AI_EVAL_BASE_URL} the candidate
 *   <li>{@code BMS_AI_EVAL_CASES} how many made-up businesses for each use, 20 unless set
 *   <li>{@code BMS_AI_EVAL_SKIP} how many of them to leave out from the first, to go on with a run that stopped
 *   <li>{@code BMS_AI_EVAL_OUT} a folder that gets the answers of the made-up businesses, to read why one was refused
 * </ul>
 */
public final class RealAnswers {

    public static final String KEY = "BMS_AI_EVAL_KEY";

    /** The per call cap and the thinking room of a gateway with nothing configured. */
    private static final int MAX_TOKENS = 800;

    /** @param codes why it was refused, in the closed words of the use's own check; empty when accepted */
    public record Judged(boolean accepted, List<String> codes, List<String> shown) {}

    /** One made-up business: the request the application would send, and the application's check of the answer. */
    public record Case(String name, LlmClient.Request request, Function<String, Judged> check) {}

    public record Report(String use, int cases, int accepted, Map<String, Integer> codes) {

        /** The bar of issue #1371: nine in ten, 18 of 20. */
        public boolean goodEnough() {
            return accepted * 10 >= cases * 9;
        }

        @Override
        public String toString() {
            return use + ": " + accepted + " of " + cases + " accepted, refused by " + codes;
        }
    }

    private RealAnswers() {}

    private static String env(String name, String otherwise) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? otherwise : value;
    }

    public static int cases() {
        return Integer.parseInt(env("BMS_AI_EVAL_CASES", "20"));
    }

    /** Asks the model once for each case, one after another, and prints a line for each and the total. */
    public static Report run(String use, List<Case> all) throws IOException {
        List<Case> cases =
                all.subList(Math.min(all.size(), Integer.parseInt(env("BMS_AI_EVAL_SKIP", "0"))), all.size());
        String baseUrl = env("BMS_AI_EVAL_BASE_URL", "https://api.anthropic.com/v1");
        boolean schemaOnly = baseUrl.contains(AiProperties.SCHEMA_ONLY_HOST);
        JsonMapper mapper = JsonMapper.builder().build();
        LlmClient client = OpenAiCompatibleFactory.build(
                        baseUrl,
                        System.getenv(KEY),
                        env("BMS_AI_EVAL_MODEL", "claude-haiku-5-5"),
                        Duration.ofSeconds(AiProperties.MAX_BUDGET_SECONDS),
                        null,
                        schemaOnly,
                        false,
                        mapper)
                .orElseThrow();
        int accepted = 0;
        Map<String, Integer> codes = new TreeMap<>();
        for (Case c : cases) {
            LlmClient.Request asked = c.request();
            LlmClient.Request sent = new LlmClient.Request(
                    asked.messages(),
                    Math.min(asked.maxTokens(), MAX_TOKENS) + (schemaOnly ? AiProperties.THINKING_TOKENS : 0),
                    asked.json(),
                    asked.schema());
            Judged judged;
            String text = "";
            int tokens = 0;
            long start = System.nanoTime();
            if (PromptScreen.check(sent).isPresent()) {
                judged = new Judged(false, List.of("input_refused"), List.of());
            } else {
                try {
                    LlmClient.Result result = client.complete(sent);
                    text = result.text();
                    tokens = result.inputTokens() + result.outputTokens();
                    judged = "length".equals(result.finishReason())
                            ? new Judged(false, List.of("cut_short"), List.of())
                            : c.check().apply(text);
                } catch (LlmException e) {
                    judged = new Judged(false, List.of(e.kind().reason()), List.of());
                }
            }
            accepted += judged.accepted() ? 1 : 0;
            List.copyOf(judged.codes()).forEach(code -> codes.merge(code, 1, Integer::sum));
            System.out.printf(
                    Locale.ROOT,
                    "%-15s %-20s %-8s %5d ms %5d tokens %s%n",
                    use,
                    c.name(),
                    judged.accepted() ? "accepted" : "refused",
                    (System.nanoTime() - start) / 1_000_000,
                    tokens,
                    judged.codes());
            keep(use, c, text, judged, mapper);
        }
        Report report = new Report(use, cases.size(), accepted, codes);
        System.out.println(report);
        return report;
    }

    private static void keep(String use, Case c, String text, Judged judged, JsonMapper mapper) throws IOException {
        String out = env("BMS_AI_EVAL_OUT", "");
        if (out.isEmpty()) {
            return;
        }
        Path folder = Files.createDirectories(Path.of(out));
        List<String> asked = new ArrayList<>();
        c.request().messages().stream().filter(m -> "user".equals(m.role())).forEach(m -> asked.add(m.content()));
        Files.writeString(
                folder.resolve(use + "-" + c.name() + ".json"),
                mapper.writerWithDefaultPrettyPrinter()
                        .writeValueAsString(Map.of(
                                "asked", asked,
                                "answer", text,
                                "accepted", judged.accepted(),
                                "codes", judged.codes(),
                                "shown", judged.shown())));
    }
}
