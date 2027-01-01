package com.rincoltech.bms.core.approvals;

import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.Money;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;

/**
 * Thrown by {@link ApprovalAction#execute} when the facts the request was approved on have changed
 * in a way the maker must see again (for example collateral handed back since the request). The
 * decision is rolled back, the request becomes {@code stale} with this message as its note (and is
 * audited), so the maker may request again at once, and the caller receives this error as it is.
 *
 * <p>The message is kept and read later by whoever asked, so it says what happened and nothing else: never what to do, since it may
 * be done already, and no balance (issue #1835, {@code ApprovalReasonGuardTest}). A refusal written for a form becomes such a
 * message through {@link #because}.
 */
public class RequestSupersededException extends ApiException {

    /** Words that invite somebody to do it once more. */
    static final Pattern INVITES = Pattern.compile("\\b(again|another|enter|choose|pick)\\b", Pattern.CASE_INSENSITIVE);

    /** An amount of money, as {@code Money.display} writes it: it may be a balance, unless the thrower declared it a fact. */
    private static final Pattern AMOUNT = Pattern.compile("\\b(" + String.join("|", Money.currencies()) + ") -?\\d");

    /** Said when a refusal has no words of its own for somebody who is not at the form. */
    static final String NO_LONGER = "What was asked for can no longer be done, so the request was not carried out.";

    public RequestSupersededException(String code, String title, String detail, Map<String, Object> extensions) {
        super(HttpStatus.CONFLICT, code, title, detail, List.of(), extensions);
    }

    /** The refusal as the reason a request ends: its fact where it gives one, else its own words without any advice or amount in them. */
    public static RequestSupersededException because(ApiException e) {
        return new RequestSupersededException(
                e.code(), e.title(), e.fact().orElseGet(() -> withoutAdvice(e)), e.extensions());
    }

    private static String withoutAdvice(ApiException e) {
        if (e.status() == HttpStatus.NOT_FOUND && "not_found".equals(e.code())) {
            return NO_LONGER;
        }
        // The detail of a form refused by its fields only says that there are some; the fields have the words.
        String words = "validation_failed".equals(e.code()) && !e.errors().isEmpty()
                ? e.errors().stream().map(FieldProblem::message).distinct().collect(Collectors.joining(" "))
                : e.getMessage();
        String said = Pattern.compile("(?<=[.!?])\\s+")
                .splitAsStream(words)
                .filter(sentence -> !INVITES.matcher(sentence).find()
                        && !AMOUNT.matcher(sentence).find())
                .collect(Collectors.joining(" "));
        return said.isBlank() ? NO_LONGER : said;
    }
}
