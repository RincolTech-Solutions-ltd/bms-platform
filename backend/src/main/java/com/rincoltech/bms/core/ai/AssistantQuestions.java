package com.rincoltech.bms.core.ai;

import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import java.util.List;
import java.util.UUID;

/**
 * The one way to ask a model that may look things up (issue #1393, ADR-220), and its own daily allowance: so many questions a
 * business, with ceilings on tokens and cost for the business and for the platform. It is counted in {@code ai_questions}, apart
 * from {@code ai_calls}, so the assistant's questions never use up what the other uses may spend, nor they what it may.
 *
 * <p>The notice, the business's own switch, the add-on and the platform's kill switch hold here as for {@link AiGateway}, and one
 * switch more, {@code BMS_ASK_TENANTS}: the businesses that may use it at all, each once its own administrator has accepted the
 * notice that tells of it ({@link AiNotice#tellsOfAsking}). Call it outside a transaction.
 */
public interface AssistantQuestions {

    /**
     * Why the signed-in person's business may not ask now, or null when it may: {@code off} (not offered to this business, or its
     * assistant is off), {@code daily_limit} or {@code unavailable} (no provider).
     */
    String refusal();

    /**
     * Whether the business is offered this and only its administrator's acceptance of the notice is missing: the assistant is on
     * under an earlier notice, or no notice was ever accepted. {@link #refusal} says {@code off} meanwhile.
     */
    boolean waitsForNotice();

    /** Questions the business may still ask today. */
    int left();

    /** Questions the business has asked today. */
    int used();

    /** Takes one of today's questions and holds the most it can cost; refused questions hold nothing. */
    Question open(UUID askedBy);

    /** Marks an answer of the signed-in person as wrong, for the people who look after the assistant; false when it is not theirs. */
    boolean wrong(UUID questionId, UUID askedBy);

    /** One question from taking it to its end. Not thread safe. Always {@link #close} it. */
    interface Question {

        UUID id();

        /** Null when the question may go ahead, else as {@link AssistantQuestions#refusal()}. */
        String refused();

        /**
         * One turn of the model, inside the question's limits of turns, tokens and seconds.
         *
         * @throws Stopped with a closed word when a limit is reached or the provider gave nothing usable
         */
        Reply turn(Request request) throws Stopped;

        /**
         * Ends the question and settles what it used.
         *
         * @param outcome {@code answered}, {@code cannot}, {@code plain} (our own choice of what was found), {@code failed} or
         *     {@code stopped} (the person left)
         * @param lookups the names of the lookups that ran, closed words
         * @param said the closed words of the lines that were shown, never their text
         */
        void close(String outcome, String reason, List<String> lookups, List<String> said);
    }

    /** A limit or a failure, as a closed word: never a text of the provider. */
    final class Stopped extends Exception {

        private final String reason;

        public Stopped(String reason) {
            super(reason);
            this.reason = reason;
        }

        public String reason() {
            return reason;
        }
    }
}
