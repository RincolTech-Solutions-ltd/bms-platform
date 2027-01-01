package com.rincoltech.bms.core.approvals;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.ApiException.FieldProblem;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

/**
 * Second review of #1840: the reason a request ends is read later by whoever asked, when it may be done already. So every sentence
 * the code keeps says what happened and never invites doing it once more, and a refusal written for a form loses its advice.
 */
class ApprovalReasonGuardTest {

    private static final Path MAIN = Path.of("src/main/java");
    /** Every way a reason gets on a request, or a fact on a refusal. */
    private static final Pattern KEPT =
            Pattern.compile("new RequestSupersededException\\(|\\.markStale\\(|\\.endAsChanged\\(|\\.withFact\\(");

    private static final Pattern LITERAL = Pattern.compile("\"((?:[^\"\\\\]|\\\\.)*)\"");

    @Test
    void noReasonInTheCodeInvitesDoingItOnceMore() throws IOException {
        List<String> reasons = new ArrayList<>();
        try (Stream<Path> files = Files.walk(MAIN)) {
            for (Path file :
                    files.filter(f -> f.toString().endsWith(".java")).sorted().toList()) {
                String code = Files.readString(file);
                Matcher kept = KEPT.matcher(code);
                while (kept.find()) {
                    reasons.add(file.getFileName() + ": " + words(code, kept.end()));
                }
            }
        }
        assertThat(reasons)
                .filteredOn(r -> RequestSupersededException.INVITES.matcher(r).find()
                        || r.contains(" ask ")
                        || r.contains(" request the "))
                .isEmpty();
        assertThat(reasons).as("the scan finds them").hasSizeGreaterThan(30);
    }

    /** Third review of #1840: a renewal takes money when it is asked for, so no sentence about a closed request denies that. */
    @Test
    void noSentenceOfAClosedRequestSaysThatNothingWasDone() throws IOException {
        try (Stream<Path> files = Files.walk(MAIN)) {
            List<Path> spoken = files.filter(f -> f.toString().endsWith(".java"))
                    // An application to join, not a request for approval.
                    .filter(f -> !f.endsWith("ApplicationsController.java"))
                    .toList();
            assertThat(spoken).hasSizeGreaterThan(100);
            for (Path file : spoken) {
                assertThat(Files.readString(file)).as("%s", file).doesNotContain("nothing was done");
            }
        }
    }

    /** The texts of a call, joined, up to the parenthesis that closes it. */
    private static String words(String code, int from) {
        StringBuilder out = new StringBuilder();
        int depth = 1;
        for (int i = from; depth > 0; i++) {
            char c = code.charAt(i);
            if (c == '"') {
                Matcher literal = LITERAL.matcher(code).region(i, code.length());
                assertThat(literal.lookingAt()).isTrue();
                out.append(literal.group(1)).append(' ');
                i = literal.end() - 1;
            } else if (c == '(') {
                depth++;
            } else if (c == ')') {
                depth--;
            }
        }
        return out.toString();
    }

    private static String reason(ApiException e) {
        return RequestSupersededException.because(e).getMessage();
    }

    @Test
    void aRefusalWrittenForAFormKeepsItsFactOnly() {
        // Said by the thrower, word for word, whatever a name in it is.
        assertThat(reason(ApiException.rule("x", "Pick axe is off. Pick another one.")
                        .withFact("Pick axe is off.")))
                .isEqualTo("Pick axe is off.");
        // Not said: the sentences that tell somebody what to do are left out.
        assertThat(reason(ApiException.rule("x", "The branch is closed. Choose another one.")))
                .isEqualTo("The branch is closed.");
        assertThat(reason(ApiException.rule("x", "Enter the amount again.")))
                .isEqualTo(RequestSupersededException.NO_LONGER);
        // A form refused by its fields: the fields have the words.
        assertThat(reason(ApiException.validation(List.of(
                        new FieldProblem("party_id", "unknown_party", "No such active beneficiary."),
                        new FieldProblem("photo", "gone", "The photo is gone. Add it again.")))))
                .isEqualTo("No such active beneficiary. The photo is gone.");
        assertThat(reason(ApiException.notFound())).isEqualTo(RequestSupersededException.NO_LONGER);
        // An amount nobody declared a fact may be a balance: the sentence is left out.
        assertThat(reason(ApiException.rule("x", "The savings hold UGX 40,000. That is less than this expense.")))
                .isEqualTo("That is less than this expense.");
        assertThat(reason(ApiException.rule("x", "The savings hold KES 1,250.50.")))
                .isEqualTo(RequestSupersededException.NO_LONGER);
        // A name that looks like one is no amount.
        assertThat(reason(ApiException.rule("x", "ABC 5 is switched off."))).isEqualTo("ABC 5 is switched off.");
        assertThat(reason(ApiException.rule("x", "The bank holds UGX -5,000.")))
                .isEqualTo(RequestSupersededException.NO_LONGER);
    }

    @Test
    void theReasonKeepsTheCodeAndIsAConflict() {
        RequestSupersededException e =
                RequestSupersededException.because(ApiException.rule("bank_too_small", "Too small."));
        assertThat(e.code()).isEqualTo("bank_too_small");
        assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
    }
}
