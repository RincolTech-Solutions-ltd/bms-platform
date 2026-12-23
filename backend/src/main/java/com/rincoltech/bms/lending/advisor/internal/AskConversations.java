package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.advisor.internal.AskEngine.Turn;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.stereotype.Component;

/**
 * The conversations going on, in this process's memory only (ADR-220 decision 5): for each its codes and, in codes, the last few
 * questions and what was told, and while a question has names that fit several, whom the person picked so far. Nothing here is
 * written to the database or a log; it ends {@link #KEEP} after the last question (looked at every minute, whether anybody asks or not), at a restart, or when newer ones need the room, and then a follow-up is read as a new question.
 */
@Component
class AskConversations implements DisposableBean {

    static final Duration KEEP = Duration.ofMinutes(30);
    static final int MOST = 500;

    /** Earlier questions a follow-up can lean on. */
    static final int TURNS = 4;

    static final class Conversation {
        final UUID id = UUID.randomUUID();
        final AskCodes codes;
        private final UUID tenantId;
        private final UUID userId;
        private final List<Turn> turns = new ArrayList<>();
        private final Map<String, UUID> picked = new HashMap<>();
        private Instant used;
        private boolean busy;

        private Conversation(UUID tenantId, UUID userId) {
            this.tenantId = tenantId;
            this.userId = userId;
            this.codes = new AskCodes();
        }

        /** Goes on from another of the same person that is still busy. */
        private Conversation(Conversation from) {
            this.tenantId = from.tenantId;
            this.userId = from.userId;
            this.codes = new AskCodes(from.codes);
            this.turns.addAll(from.turns);
        }

        /**
         * Whom the person meant by each name of the question being asked: one with two names that fit several is asked about twice, and
         * each request brings one choice. A question asked without a choice begins again.
         */
        Map<String, UUID> picked(String word, UUID id) {
            if (word == null || id == null) {
                picked.clear();
            } else {
                picked.put(word, id);
            }
            return Map.copyOf(picked);
        }

        /** The question is understood: a name in the next one is asked about again. */
        void understood() {
            picked.clear();
        }

        List<Turn> turns() {
            return List.copyOf(turns);
        }

        void add(Turn turn) {
            turns.add(turn);
            if (turns.size() > TURNS) {
                turns.removeFirst();
            }
        }
    }

    private final Map<UUID, Conversation> all = new LinkedHashMap<>(16, 0.75f, true);
    private final BusinessClock clock;
    private final ScheduledThreadPoolExecutor sweeper = new ScheduledThreadPoolExecutor(1, r -> {
        Thread t = new Thread(r, "ask-conversations");
        t.setDaemon(true);
        return t;
    });

    AskConversations(BusinessClock clock) {
        this.clock = clock;
        sweeper.scheduleWithFixedDelay(this::forget, 1, 1, TimeUnit.MINUTES);
    }

    @Override
    public void destroy() {
        sweeper.shutdownNow();
    }

    /** Drops those that are over. */
    final synchronized void forget() {
        Instant now = clock.now();
        all.values().removeIf(c -> !c.busy && !c.used.plus(KEEP).isAfter(now));
    }

    synchronized int going() {
        return all.size();
    }

    /**
     * Takes the person's conversation for one question, or begins one: an id that is over, or another person's or business's, is
     * nobody's. One that is still
     * answering another question is gone on from in a copy with an id of its own.
     */
    synchronized Conversation take(UUID id, UUID tenantId, UUID userId) {
        Instant now = clock.now();
        forget();
        Conversation found = id == null ? null : all.get(id);
        if (found == null || !found.tenantId.equals(tenantId) || !found.userId.equals(userId)) {
            found = new Conversation(tenantId, userId);
            all.put(found.id, found);
            var oldest = all.values().iterator();
            while (all.size() > MOST && oldest.hasNext()) {
                if (oldest.next() != found) {
                    oldest.remove();
                }
            }
        } else if (found.busy) {
            // The person stopped the last question, and the model's turn takes a while to end: the next one goes on
            // from what was
            // said before it. The day's allowance holds how many can run.
            found = new Conversation(found);
            all.put(found.id, found);
        }
        found.used = now;
        found.busy = true;
        return found;
    }

    synchronized void give(Conversation c) {
        c.used = clock.now();
        c.busy = false;
    }
}
