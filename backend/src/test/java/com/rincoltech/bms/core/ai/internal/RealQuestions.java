package com.rincoltech.bms.core.ai.internal;

import com.rincoltech.bms.core.ai.AssistantModel;
import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import com.rincoltech.bms.core.ai.AssistantModel.Usage;
import com.rincoltech.bms.core.ai.AssistantQuestions.Question;
import com.rincoltech.bms.core.ai.AssistantQuestions.Stopped;
import com.rincoltech.bms.core.ai.LlmException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import tools.jackson.databind.json.JsonMapper;

/**
 * Real questions to a real model through the application's own adapter, input screen and limits (issue #1393), for the evaluation of
 * the assistant. It runs only when {@code BMS_AI_EVAL_KEY} is set, never in CI, and costs money; see {@link RealAnswers} for the
 * other variables. {@code BMS_ASK_EFFORT} picks how much the model thinks.
 */
public final class RealQuestions {

    private RealQuestions() {}

    public static AssistantModel model(String name, String effort) {
        return new MessagesClient(
                "https://api.anthropic.com/v1",
                System.getenv(RealAnswers.KEY),
                name,
                effort,
                JsonMapper.builder().build());
    }

    /** One question, with what it used. */
    public static final class Asked implements Question {

        private final AssistantModel model;
        private final long start = System.nanoTime();
        public final List<Usage> usage = new ArrayList<>();
        public final List<Request> requests = new ArrayList<>();
        public final List<Reply> replies = new ArrayList<>();

        public Asked(AssistantModel model) {
            this.model = model;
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
        public Reply turn(Request request) throws Stopped {
            requests.add(request);
            for (String text : request.texts()) {
                if (PromptScreen.check(text).isPresent()) {
                    throw new Stopped("input_refused");
                }
            }
            long left = AssistantQuestionsService.SECONDS - (System.nanoTime() - start) / 1_000_000_000L;
            if (left < 1) {
                throw new Stopped("time");
            }
            try {
                Reply reply = model.turn(request, (int) Math.min(left, AssistantQuestionsService.TURN_SECONDS));
                usage.add(reply.usage());
                replies.add(reply);
                if (reply.cutShort()) {
                    throw new Stopped("cut_short");
                }
                return reply;
            } catch (LlmException e) {
                throw new Stopped(e.kind().reason() + "_" + e.httpStatus());
            }
        }

        @Override
        public void close(String outcome, String reason, List<String> lookups, List<String> said) {}
    }
}
