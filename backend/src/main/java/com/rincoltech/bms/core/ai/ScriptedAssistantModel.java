package com.rincoltech.bms.core.ai;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.function.Function;

/**
 * The stub of {@link AssistantModel} for tests and development, as {@link RecordingLlmClient} is for {@link LlmClient}: it answers
 * from a script and keeps what it was asked. Created only when {@code BMS_AI_PROVIDER=recording}, which startup refuses outside the
 * dev and test profiles. With an empty script every turn fails as if the provider were away.
 */
public final class ScriptedAssistantModel implements AssistantModel {

    private final String model;
    private final Deque<Function<Request, Reply>> script = new ArrayDeque<>();
    private final List<Request> requests = new ArrayList<>();

    public ScriptedAssistantModel(String model) {
        this.model = model;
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
        Function<Request, Reply> next;
        synchronized (this) {
            requests.add(request);
            next = script.pollFirst();
        }
        if (next == null) {
            throw new LlmException(LlmException.Kind.PROVIDER_ERROR, 503, 1);
        }
        return next.apply(request);
    }

    public synchronized ScriptedAssistantModel then(Function<Request, Reply> answer) {
        script.addLast(answer);
        return this;
    }

    public synchronized List<Request> requests() {
        return List.copyOf(requests);
    }

    public synchronized void reset() {
        script.clear();
        requests.clear();
    }
}
