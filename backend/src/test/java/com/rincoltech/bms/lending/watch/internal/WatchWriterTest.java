package com.rincoltech.bms.lending.watch.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.core.ai.LlmClient;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * The write-up's request and its checks (ADR-193 decision 4, FR-INS-11): codes in the order they appear, the fixed
 * instructions first and only coded sentences after them, and an answer kept only when every number and code of every
 * line is in the finding it rewrites and no line blames anyone. Every id and amount is fabricated.
 */
class WatchWriterTest {

    static final UUID OFFICER = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
    static final UUID OTHER_OFFICER = UUID.fromString("00000000-0000-4000-8000-0000000000a2");
    static final UUID LOAN = UUID.fromString("00000000-0000-4000-8000-0000000000b1");
    static final UUID PRODUCT = UUID.fromString("00000000-0000-4000-8000-0000000000c1");
    static final UUID BRANCH = UUID.fromString("00000000-0000-4000-8000-0000000000d1");

    static List<Finding> top() {
        return List.of(
                new Finding(
                        "first_miss",
                        "slipping",
                        "medium",
                        Finding.loan(LOAN)
                                + " missed the one due 12 Dec: UGX 100,000 unpaid. UGX 400,000 is still owed.",
                        400_000,
                        1,
                        "loan",
                        LOAN),
                new Finding(
                        "officer_facts",
                        "officer",
                        "medium",
                        Finding.officer(OFFICER) + " collected UGX 100,000 of UGX 400,000 due (25%; the business 67%).",
                        300_000,
                        3,
                        "insights",
                        null),
                new Finding(
                        "vintage_arrears",
                        "trend",
                        "high",
                        "Loans of " + Finding.product(PRODUCT) + " at " + Finding.branch(BRANCH)
                                + " given out in Aug"
                                + " 2026: 3 of 4 are behind (75%); " + Finding.officer(OTHER_OFFICER) + " and "
                                + Finding.officer(OFFICER) + " gave them out.",
                        300_000,
                        3,
                        "insights",
                        null));
    }

    @Test
    void codesFollowTheOrderTheyAppearAndTheSameThingKeepsItsCode() {
        WatchWriter.Coded coded = WatchWriter.code(top());
        assertThat(coded.sentences())
                .containsExactly(
                        "Loan L1 missed the one due 12 Dec: UGX 100,000 unpaid. UGX 400,000 is still owed.",
                        "Officer A collected UGX 100,000 of UGX 400,000 due (25%; the business 67%).",
                        "Loans of Product A at Branch 1 given out in Aug 2026: 3 of 4 are behind (75%);"
                                + " Officer B and Officer A gave them out.");
        assertThat(coded.codes())
                .containsExactly(
                        Map.entry("Loan L1", "l:" + LOAN),
                        Map.entry("Officer A", "o:" + OFFICER),
                        Map.entry("Product A", "p:" + PRODUCT),
                        Map.entry("Branch 1", "b:" + BRANCH),
                        Map.entry("Officer B", "o:" + OTHER_OFFICER));
        assertThat(WatchWriter.letters(0)).isEqualTo("A");
        assertThat(WatchWriter.letters(25)).isEqualTo("Z");
        assertThat(WatchWriter.letters(26)).isEqualTo("AA");
    }

    @Test
    void theRequestPutsTheFixedInstructionsFirstAndOnlyCodedSentencesAfter() {
        LlmClient.Request request = WatchWriter.request(WatchWriter.code(top()));
        assertThat(request.messages()).hasSize(2);
        assertThat(request.messages().get(0).role()).isEqualTo("system");
        assertThat(request.messages().get(0).content()).isEqualTo(WatchWriter.INSTRUCTIONS);
        String user = request.messages().get(1).content();
        assertThat(user).startsWith("Findings:\n1. Loan L1 missed");
        assertThat(user)
                .doesNotContain(LOAN.toString())
                .doesNotContain(OFFICER.toString())
                .doesNotContain("{");
        assertThat(request.json()).isTrue();
    }

    @Test
    void anAnswerIsKeptWhenEveryNumberAndCodeIsInItsFinding() {
        WatchWriter.Coded coded = WatchWriter.code(top());
        var lines = WatchWriter.read("""
            {"lines": [
              {"finding": 1, "text": "Loan L1 missed the instalment due 12 Dec, leaving UGX 100,000 unpaid, and UGX 400,000 is still owed."},
              {"finding": 2, "text": "Officer A collected UGX 100,000 of UGX 400,000 due, which is 25%, against 67% for the business."}
            ]}\
            """, coded);
        assertThat(lines).isPresent();
        assertThat(lines.get()).extracting(WatchWriter.Line::linkKind).containsExactly("loan", "insights");
        assertThat(lines.get().get(0).linkId()).isEqualTo(LOAN);
    }

    @Test
    void anInventedNumberAWrongCodeBlameOrABadShapeDropsTheWholeAnswer() {
        WatchWriter.Coded coded = WatchWriter.code(top());
        for (String answer : List.of(
                // A number that is not in the finding.
                "{\"lines\": [{\"finding\": 1, \"text\": \"Loan L1 owes UGX 450,000.\"}]}",
                // A rounded number.
                "{\"lines\": [{\"finding\": 2, \"text\": \"Officer A collected about 30% of what was" + " due.\"}]}",
                // A code from another finding.
                "{\"lines\": [{\"finding\": 2, \"text\": \"Officer B collected UGX 100,000.\"}]}",
                // Blame.
                "{\"lines\": [{\"finding\": 2, \"text\": \"Officer A is lazy: UGX 100,000 of UGX" + " 400,000.\"}]}",
                // A finding it was not given, or twice.
                "{\"lines\": [{\"finding\": 4, \"text\": \"Loan L1.\"}]}",
                "{\"lines\": [{\"finding\": 1, \"text\": \"Loan L1.\"}, {\"finding\": 1, \"text\": \"Loan"
                        + " L1.\"}]}",
                // A token, text that is not JSON, no lines.
                "{\"lines\": [{\"finding\": 1, \"text\": \"{l:" + LOAN + "} missed.\"}]}",
                "Loan L1 missed a payment.",
                "{\"lines\": []}")) {
            assertThat(WatchWriter.read(answer, coded)).as(answer).isEmpty();
        }
    }

    @Test
    void aKeptLineIsShownWithNamesTheLongestCodeFirst() {
        Map<String, String> codes = new java.util.LinkedHashMap<>();
        codes.put("Loan L1", "l:" + LOAN);
        codes.put("Loan L10", "l:" + OTHER_OFFICER);
        codes.put("Officer A", "o:" + OFFICER);
        Map<String, String> names = Map.of("l:" + LOAN, "Loan LN0001", "o:" + OFFICER, "Test Officer 01");
        assertThat(WatchWriter.forOwner("Loan L10 and Loan L1 are with Officer A.", codes, names))
                .isEqualTo("A loan and Loan LN0001 are with Test Officer 01.");
    }

    /** ADR-209: the schema sent to a provider that takes nothing else is strict and is the shape the prompt asks for. */
    @Test
    void theAnswerSchemaIsStrictAndTheShapeOfThePrompt() {
        com.rincoltech.bms.core.ai.AnswerSchemas.check(
                WatchWriter.SCHEMA, "{\"lines\": [{\"finding\": 1, \"text\": \"Loan L1.\"}]}");
    }

    /**
     * Issue #1371: a true line about a loan officer is longer than the 240 characters once allowed, as is our own sentence;
     * the length let nothing else through.
     */
    @Test
    void aLineAboutAnOfficersFourWeeksPassesAndEveryOtherRuleStillHolds() {
        String source =
                "Officer A collected UGX 38,805,600 of UGX 42,180,000 due in the last 4 weeks (92%; the business as a"
                        + " whole 65%). In the same 4 weeks 5 of their loans fell behind, 1 was written off (UGX"
                        + " 6,300,000) and 3 were rescheduled. 2 loans they gave out in the last 6 months are already over"
                        + " 30 days late, with UGX 7,800,000 owed.";
        String line = source.replace("(92%; the business as a whole 65%)", "(92%, against 65% for the whole business)");
        assertThat(line.length()).isGreaterThan(300);
        assertThat(WatchWriter.passes(line, source)).isTrue();
        assertThat(WatchWriter.passes(line.replace("7,800,000", "8,700,000"), source))
                .isFalse();
        assertThat(WatchWriter.passes(line.replace("Officer A", "Officer B"), source))
                .isFalse();
        assertThat(WatchWriter.passes(line + " Officer A is careless.", source)).isFalse();
        assertThat(WatchWriter.passes(line + " ".repeat(100) + "Look at it.", source))
                .isFalse();
    }

    /** Issue #1375: every number and code is the finding's, but a figure is told of something or someone else. */
    @Test
    void aFigureToldOfAnotherLabelLoanOrPeriodIsRefused() {
        String officer =
                "Officer A collected UGX 38,805,600 of UGX 42,180,000 due in the last 4 weeks (92%; the business as"
                        + " a whole 65%). In the same 4 weeks 5 of their loans fell behind, 1 was written off (UGX 6,300,000) and 3"
                        + " were rescheduled.";
        String loan =
                "Loan L1 was given out at UGX 762,000, above the UGX 277,500 limit of Product B. UGX 976,500 is still"
                        + " owed.";
        String behind =
                "Loans of Product A at Branch 1 given out in Aug 2026: 6 of 16 are behind on payments (38%), against"
                        + " 9% of all loans given out in the last 12 months. UGX 231,000 is owed on them.";
        String tail = " In the same 4 weeks 5 of their loans fell behind, 1 was written off (UGX 6,300,000) and 3 were"
                + " rescheduled.";
        String due = "Officer A collected UGX 38,805,600 of UGX 42,180,000 due in the last 4 weeks";
        for (Map.Entry<String, String> e : List.of(
                // the officer's share and the business's swapped, in each wording
                Map.entry(due + " (65%; the business as a whole 92%)." + tail, officer),
                Map.entry(due + ", which is 65%, against 92% for the business as a whole." + tail, officer),
                Map.entry(due + " (92% for the business as a whole; 65%)." + tail, officer),
                Map.entry(due + ", 92% for the business as a whole and 65% for the officer." + tail, officer),
                // the business's share left out
                Map.entry(due + " (92%)." + tail, officer),
                // collected and due, and the counts, swapped
                Map.entry(officer.replace("collected", "was due").replace(" due in", " collected in"), officer),
                Map.entry(
                        officer.replace("fell behind", "were rescheduled")
                                .replace("3 were rescheduled", "3 fell behind"),
                        officer),
                Map.entry(officer.replace(" 5 of", " 3 of").replace(" 3 were", " 5 were"), officer),
                // the loan's amount and the limit, below for above, paid for owed
                Map.entry(loan.replace("762,000, above the UGX 277,500", "277,500, above the UGX 762,000"), loan),
                Map.entry(loan.replace("above", "below"), loan),
                Map.entry(loan.replace("still owed", "already paid"), loan),
                Map.entry(loan.replace("above the", "not above the"), loan),
                // the two groups swapped, and how many of how many
                Map.entry(behind.replace("38%", "9%").replace("against 9%", "against 38%"), behind),
                Map.entry(behind.replace("6 of 16", "16 of 6"), behind),
                Map.entry(behind.replace("behind on", "ahead on"), behind))) {
            assertThat(WatchWriter.passes(e.getKey(), e.getValue()))
                    .as(e.getKey())
                    .isFalse();
        }
        for (Map.Entry<String, String> e : List.of(
                Map.entry(due + ", which is 92%, while the business as a whole collected 65%." + tail, officer),
                Map.entry(
                        due + " (92%, against 65% for the whole business)."
                                + tail.replace("the same 4 weeks", "that time"),
                        officer),
                Map.entry(
                        "Loan L1 was issued at UGX 762,000, which is above the UGX 277,500 limit for Product B, and UGX"
                                + " 976,500 is still owed on it.",
                        loan),
                Map.entry(
                        "Of the 16 Product A loans given out at Branch 1 in August 2026, 6 (38%) are behind on payments,"
                                + " compared with 9% of all loans given out in the last 12 months. UGX 231,000 is owed on them.",
                        behind),
                Map.entry(
                        "At Branch 1, 6 of 16 Product A loans given out in Aug 2026 are behind on payments (38%), against 9%"
                                + " of all loans given out in the last 12 months. UGX 231,000 is still owed on them.",
                        behind))) {
            assertThat(WatchWriter.passes(e.getKey(), e.getValue()))
                    .as(e.getKey())
                    .isTrue();
        }
    }

    @Test
    void theRuleThatRefusedAnAnswerIsNamed() {
        WatchWriter.Coded coded = new WatchWriter.Coded(
                List.of(new Finding("first_miss", "slipping", "high", "x", 1, 1, "insights", null)),
                List.of("Loan L1 missed a payment: UGX 100,000 unpaid."),
                Map.of());
        Map.of(
                        "Loan L1 owes UGX 999,999.", "invented_number",
                        "Loan L2 owes UGX 100,000.", "invented_number",
                        "Officer A missed UGX 100,000.", "unknown_code",
                        "Loan L1 is a fraud.", "blame")
                .forEach((line, rule) -> assertThat(
                                WatchWriter.check("{\"lines\": [{\"finding\": 1, \"text\": \"" + line + "\"}]}", coded)
                                        .refusedBy())
                        .as(line)
                        .isEqualTo(rule));
        assertThat(WatchWriter.check("Sorry.", coded).refusedBy()).isEqualTo("not_json");
        assertThat(WatchWriter.check("{\"lines\": []}", coded).refusedBy()).isEqualTo("line_count");
    }
}
