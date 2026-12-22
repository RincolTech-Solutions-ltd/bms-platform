package com.rincoltech.bms.lending.advisor.internal;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/** The bodies of {@code /api/v1/lending/advisor/ask} (chapter 7 section 7.11.24, issue #1393, ADR-216). */
final class AskApi {

    private AskApi() {}

    /** @param chosen what the person picked for a name that fitted several */
    @Schema(name = "AskBusinessRequest")
    record AskRequest(
            @NotBlank @Size(min = 2, max = AskQuestion.MAX) String question,

            @Schema(description = "The conversation this follows, from an earlier answer; null for a new one")
            UUID conversationId,

            Chosen chosen) {

        @Override
        public String toString() {
            return "AskRequest[chars=" + (question == null ? 0 : question.length()) + "]";
        }
    }

    @Schema(name = "AskBusinessChosen")
    record Chosen(@NotBlank @Size(max = AskQuestion.MAX) String word, UUID id) {

        @Override
        public String toString() {
            return "Chosen[]";
        }
    }

    @Schema(name = "AskBusinessStatus")
    record StatusView(
            @Schema(description = "Whether a question may be asked now")
            boolean on,

            @Schema(description = "Why not: off, daily_limit, unavailable or not_allowed; null when it may")
            String reason,

            @Schema(description = "What to tell the person when it may not, else null")
            String text,

            @Schema(description = "Questions the business may still ask today")
            int left,

            @Schema(description = "A few questions that fit this business now")
            List<String> examples) {}

    /** A screen to open: {@code loan} and {@code member} with the id. */
    @Schema(name = "AskBusinessLink")
    record LinkView(
            @Schema(
                    description =
                            "loan, member, members, loans, late, insights, performance, investments, reports or help")
            String screen,

            UUID id) {}

    @Schema(name = "AskBusinessRow")
    record RowView(String text, LinkView link) {}

    @Schema(name = "AskBusinessLine")
    record LineView(String text, List<RowView> rows, LinkView link) {}

    @Schema(name = "AskBusinessOption")
    record OptionView(UUID id, String name, String detail) {}

    @Schema(
            name = "AskBusinessChoice",
            description = "A name in the question fits several: the person picks one and asks again")
    record ChoiceView(String word, List<OptionView> options) {}

    /** The answer, every word of it written by our code. */
    @Schema(name = "AskBusinessAnswer")
    record AnswerView(
            @Schema(
                    description =
                            "answered; cannot (the records do not hold it, or only part); plain (our own choice of what was"
                                    + " found); choose (a name fits several); language; not_allowed; refused (off, the day's questions are"
                                    + " used, or no provider); failed")
            String kind,

            @Schema(description = "A closed word for refused, plain and failed; else null")
            String reason,

            @Schema(description = "To mark this answer as wrong; null when nothing was asked")
            UUID questionId,

            UUID conversationId,

            @Schema(description = "A sentence over the lines, or null")
            String before,

            List<LineView> lines,

            @Schema(description = "A sentence under the lines, or null")
            String after,

            @Schema(description = "The screen that goes with before or after")
            LinkView link,

            @Schema(description = "One thing to do next, or null")
            RowView step,

            List<String> notes,
            ChoiceView choice,
            int left) {

        @Override
        public String toString() {
            return "AnswerView[kind=" + kind + "]";
        }
    }

    /** One step of the work, while it goes on. */
    @Schema(name = "AskBusinessProgress")
    record ProgressView(String text) {}

    @Schema(name = "AskBusinessWrong")
    record WrongView(boolean noted) {}
}
