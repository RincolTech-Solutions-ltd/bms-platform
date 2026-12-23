package com.rincoltech.bms.lending.advisor.internal;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/** The bodies of {@code /api/v1/lending/advisor/ask} (chapter 7 section 7.11.24, issue #1393, ADR-220). */
final class AskApi {

    private AskApi() {}

    /** @param chosen what the person picked for a name that fitted several */
    @Schema(name = "AskBusinessRequest")
    record AskRequest(
            @NotBlank @Size(min = 2, max = AskQuestion.MAX) String question,

            @Schema(description = "The conversation this follows, from an earlier answer; null for a new one")
            UUID conversationId,

            Chosen chosen,

            @Schema(description = "The branch chosen at the top of the screen; null for all of them")
            UUID branchId) {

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

            @Schema(
                    description =
                            "Offered to the business and waiting for its administrator to accept the notice; reason is off meanwhile")
            boolean notice,

            @Schema(description = "Questions the business may still ask today")
            int left,

            @Schema(description = "Questions the business has asked today")
            int used,

            @Schema(description = "A few questions that fit this business now")
            List<String> examples,

            @Schema(
                    description =
                            "What the answers are about: a branch, all of them, or what this person may see; null where there is one branch")
            String covers) {}

    /** A screen to open: {@code loan} and {@code member} with the id. */
    @Schema(name = "AskBusinessLink")
    record LinkView(
            @Schema(
                    description =
                            "loan, member, members, loans, late, insights, performance, investments, reports or help")
            String screen,

            UUID id,

            @Schema(description = "For late: the branch the line was about, or null")
            UUID branchId,

            @Schema(description = "For late: the loan officer the line was about, or null")
            UUID officerId) {}

    /** Whom to call: only for a person who may see the number, and never written to a log. */
    @Schema(
            name = "AskBusinessCall",
            description = "The borrower of a row to call; null without lending.members.contact in the loan's branch")
    record CallView(String name, String phone) {

        @Override
        public String toString() {
            return "CallView[]";
        }
    }

    @Schema(name = "AskBusinessRow")
    record RowView(String text, LinkView link, CallView call) {}

    /** @param amounts one for each head, without the currency; a loss has a minus before it */
    @Schema(name = "AskBusinessTableRow")
    record TableRowView(String label, List<String> amounts) {}

    @Schema(
            name = "AskBusinessTable",
            description = "Two or three periods or branches side by side: what each column is of stands once, in heads")
    record TableView(String currency, List<String> heads, List<TableRowView> rows) {}

    @Schema(name = "AskBusinessLine")
    record LineView(
            String text,
            TableView table,
            List<RowView> rows,
            LinkView link,

            @Schema(description = "Words the person may copy and send, or null")
            String copy,

            @Schema(description = "The rows are people to call")
            boolean call) {}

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

            @Schema(description = "The amount the answer is about, to stand large over it, or null")
            String figure,

            List<LineView> lines,

            @Schema(description = "A sentence under the lines, or null")
            String after,

            @Schema(description = "The screen that goes with before or after")
            LinkView link,

            @Schema(description = "One thing to do next, or null")
            RowView step,

            List<String> notes,
            ChoiceView choice,

            @Schema(description = "Up to two questions that go on from this answer")
            List<String> next,

            @Schema(description = "What the answer is about, as in the status")
            String covers,

            int left) {

        @Override
        public String toString() {
            return "AnswerView[kind=" + kind + "]";
        }
    }

    /** One step of the work: what goes on now, or what is finished. */
    @Schema(name = "AskBusinessProgress")
    record ProgressView(
            @Schema(description = "What goes on now, or null")
            String text,

            @Schema(description = "A lookup that has just been finished, or null; each is told once")
            String done) {}

    @Schema(name = "AskBusinessWrong")
    record WrongView(boolean noted) {}
}
