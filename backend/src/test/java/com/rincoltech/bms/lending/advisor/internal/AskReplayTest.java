package com.rincoltech.bms.lending.advisor.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.AssistantModel.Call;
import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import com.rincoltech.bms.core.ai.AssistantModel.Usage;
import com.rincoltech.bms.core.ai.AssistantQuestions.Question;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Outcome;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Turn;
import com.rincoltech.bms.lending.advisor.internal.OwnerQuestions.Q;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The answers to the questions of {@link OwnerQuestions}, made again from what the real model chose in the last run that was read
 * (issue #1393): {@code ask/owner-answers.json} holds each question, the lookups and lines the model picked, and the answer. A change
 * of a sentence shows here as a changed answer, to be read by a person, with no call to a model. {@code BMS_ASK_REWRITE=true} writes
 * the file again from the same choices.
 */
class AskReplayTest {

    private static final String FILE = "ask/owner-answers.json";

    private final JsonMapper mapper = JsonMapper.builder().build();

    /** What the model said, in order. */
    private final class Said implements Question {
        private final Deque<Reply> replies = new ArrayDeque<>();

        Said(JsonNode saved) {
            for (JsonNode r : saved) {
                List<Call> calls = new ArrayList<>();
                for (JsonNode c : r.path("calls")) {
                    calls.add(new Call("c" + calls.size(), c.path("name").asString(), c.path("input")));
                }
                replies.add(new Reply(
                        calls,
                        r.path("answer").asString(""),
                        false,
                        false,
                        mapper.createArrayNode(),
                        new Usage(0, 0, 0, 0)));
            }
        }

        @Override
        public UUID id() {
            return new UUID(0, 0);
        }

        @Override
        public String refused() {
            return null;
        }

        @Override
        public Reply turn(Request request) {
            return replies.remove();
        }

        @Override
        public void close(String outcome, String reason, List<String> lookups, List<String> said) {}
    }

    @Test
    void frAia19_theAnswersThatWereReadAreStillTheAnswers() throws IOException {
        JsonNode saved;
        try (var in = AskReplayTest.class.getResourceAsStream("/" + FILE)) {
            saved = mapper.readTree(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        assertThat(saved).hasSize(OwnerQuestions.ALL.size());
        List<AskCodes> allCodes = new ArrayList<>();
        List<List<Turn>> allTurns = new ArrayList<>();
        AskCodes codes;
        List<Turn> turns;
        List<ObjectNode> again = new ArrayList<>();
        for (int i = 0; i < OwnerQuestions.ALL.size(); i++) {
            Q q = OwnerQuestions.ALL.get(i);
            JsonNode was = saved.get(i);
            MadeUpLender b = MadeUpLender.business(q.business());
            int before = OwnerQuestions.follows(i + 1);
            codes = before == 0 ? new AskCodes() : allCodes.get(before - 1);
            turns = before == 0 ? new ArrayList<>() : new ArrayList<>(allTurns.get(before - 1));
            allCodes.add(codes);
            allTurns.add(turns);
            String asked = OwnerQuestions.filled(q.text(), b);
            AskQuestion.Cleaned cleaned = AskQuestion.clean(asked, b.directory(), codes, Map.of());
            String answer;
            if (cleaned.choice() != null && cleaned.change()) {
                answer = AskPrompt.Cannot.CHANGE.text;
            } else if (cleaned.sent() == null) {
                answer = AskBusinessService.LANGUAGE;
            } else {
                AskEngine engine =
                        new AskEngine(new AskLookups(b, b, b, p -> true, codes::type), codes, mapper, x -> {});
                Outcome o = engine.ask(new Said(was.path("replies")), cleaned.sent(), turns);
                answer = AskShown.asText(AskShown.of(o, cleaned, b.reach().everything(), codes, b::names));
                turns.add(new Turn(cleaned.sent(), AskShown.told(o, engine::coded)));
            }
            ObjectNode row = mapper.createObjectNode();
            row.put("business", q.business());
            row.put("asked", asked);
            row.put("sent", cleaned.sent());
            row.set("replies", was.path("replies").isMissingNode() ? mapper.createArrayNode() : was.path("replies"));
            row.set("answer", mapper.valueToTree(answer.lines().toList()));
            again.add(row);
        }
        if (Boolean.parseBoolean(System.getenv("BMS_ASK_REWRITE"))) {
            Files.writeString(
                    Path.of("src/test/resources", FILE),
                    mapper.writerWithDefaultPrettyPrinter().writeValueAsString(again) + "\n");
            return;
        }
        for (int i = 0; i < again.size(); i++) {
            assertThat(again.get(i).get("answer").toPrettyString())
                    .as("question %d, %s", i + 1, again.get(i).get("asked"))
                    .isEqualTo(saved.get(i).get("answer").toPrettyString());
        }
    }
}
