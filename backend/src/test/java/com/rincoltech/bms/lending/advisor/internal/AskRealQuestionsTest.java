package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.AssistantModel;
import com.rincoltech.bms.core.ai.AssistantModel.Usage;
import com.rincoltech.bms.core.ai.internal.RealAnswers;
import com.rincoltech.bms.core.ai.internal.RealQuestions;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Outcome;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Turn;
import com.rincoltech.bms.lending.advisor.internal.OwnerQuestions.Q;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import tools.jackson.databind.json.JsonMapper;

/**
 * The questions of {@link OwnerQuestions} asked of a real model through the real lookups, checks and adapter, on five made-up
 * businesses (issue #1393). It writes every answer to {@code BMS_AI_EVAL_OUT}, to be read against the records: whether an answer is
 * useful is a person's judgement, not this test's. Never in CI: it needs {@code BMS_AI_EVAL_KEY} and costs money.
 */
class AskRealQuestionsTest {

    @Test
    @EnabledIfEnvironmentVariable(named = RealAnswers.KEY, matches = ".+")
    void everyQuestionOfOwners() throws IOException {
        assertThat(run()).isEqualTo(OwnerQuestions.ALL.size());
    }

    private static String env(String name, String otherwise) {
        String v = System.getenv(name);
        return v == null || v.isBlank() ? otherwise : v;
    }

    static int run() throws IOException {
        JsonMapper mapper = JsonMapper.builder().build();
        AssistantModel model =
                RealQuestions.model(env("BMS_AI_EVAL_MODEL", "claude-haiku-5-5"), env("BMS_ASK_EFFORT", "low"));
        String only = env("BMS_ASK_ONLY", "");
        StringBuilder out = new StringBuilder();
        List<Map<String, Object>> rows = new ArrayList<>();
        Map<Integer, AskCodes> allCodes = new LinkedHashMap<>();
        Map<Integer, List<Turn>> allTurns = new LinkedHashMap<>();
        int n = 0;
        for (Q q : OwnerQuestions.ALL) {
            n++;
            if (!only.isEmpty() && !List.of(only.split(",")).contains(String.valueOf(n))) {
                continue;
            }
            MadeUpLender b = MadeUpLender.business(q.business());
            int before = OwnerQuestions.follows(n);
            AskCodes codes = allCodes.getOrDefault(before, new AskCodes());
            List<Turn> turns = new ArrayList<>(allTurns.getOrDefault(before, List.of()));
            allCodes.put(n, codes);
            allTurns.put(n, turns);
            String asked = OwnerQuestions.filled(q.text(), b);
            AskQuestion.Cleaned cleaned = AskQuestion.clean(asked, b.directory(), codes, Map.of());
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("n", n);
            row.put("business", q.business());
            row.put("asked", asked);
            row.put("wants", q.wants());
            row.put("sent", cleaned.sent());
            if (cleaned.sent() == null) {
                row.put("kind", cleaned.foreign() ? "language" : cleaned.change() ? "cannot" : "choose");
                rows.add(row);
                continue;
            }
            List<String> looked = new ArrayList<>();
            AskCodes c = codes;
            AskEngine engine = new AskEngine(
                    new AskLookups(b, b, b, p -> true, c::type), c, mapper, w -> looked.add(String.valueOf(w.text())));
            RealQuestions.Asked question = new RealQuestions.Asked(model);
            long start = System.nanoTime();
            Outcome o = engine.ask(question, cleaned.sent(), turns);
            long ms = (System.nanoTime() - start) / 1_000_000;
            AskShown.Shown shown = AskShown.of(o, cleaned, b.reach().everything(), c, b::names);
            turns.add(new Turn(cleaned.sent(), AskShown.told(o, engine::coded)));
            row.put("kind", o.kind());
            row.put("reason", o.reason());
            row.put("lookups", o.lookups());
            row.put("answer", AskShown.asText(shown));
            row.put("said", o.said());
            row.put(
                    "replies",
                    question.replies.stream()
                            .map(r -> r.calls().isEmpty()
                                    ? Map.of("answer", r.answer())
                                    : Map.of(
                                            "calls",
                                            r.calls().stream()
                                                    .map(x -> Map.of("name", x.name(), "input", x.input()))
                                                    .toList()))
                            .toList());
            row.put("ms", ms);
            row.put("turns", question.usage.size());
            row.put("usage", question.usage.stream().map(Usage::toString).toList());
            row.put("tokens", question.usage.stream().mapToLong(Usage::tokens).sum());
            row.put(
                    "transcript",
                    question.requests.isEmpty()
                            ? ""
                            : String.join(
                                    "\n----\n", question.requests.getLast().texts()));
            rows.add(row);
            System.out.println(n + " " + o.kind() + " " + ms + " ms " + question.usage.size() + " turns " + o.lookups()
                    + (o.reason() == null ? "" : " " + o.reason()));
        }
        Files.writeString(
                Path.of(env("BMS_AI_EVAL_OUT", "."), "ask-" + model.model() + ".json"),
                mapper.writerWithDefaultPrettyPrinter().writeValueAsString(rows));
        return rows.size();
    }

    /** For a machine without Maven: the same run from the command line. */
    public static void main(String[] args) throws IOException {
        System.out.println(run() + " questions");
    }
}
