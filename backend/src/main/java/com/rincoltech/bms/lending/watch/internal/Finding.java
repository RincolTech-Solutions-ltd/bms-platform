package com.rincoltech.bms.lending.watch.internal;

import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * One thing worth a look (ADR-193). The sentence is written once, as a template in which every officer, loan, member,
 * product and branch is a token such as <code>{o:&lt;uuid&gt;}</code>: rendered with names for the owner's card, and with
 * codes such as {@code Officer A} for the model, so the same facts are told twice and no name can slip into a prompt.
 *
 * @param kind what was found: {@code first_miss}, {@code paying_later}, {@code ending_with_balance},
 *     {@code vintage_arrears}, {@code officer_facts}, {@code receipts_reversed}, {@code back_dated_receipts},
 *     {@code repeat_reschedules}, {@code several_loans}, {@code above_limit} or {@code no_guarantor}
 * @param check the family: {@code slipping}, {@code trend}, {@code officer}, {@code cash} or {@code risk}
 * @param severity {@code high}, {@code medium} or {@code low}
 * @param template the sentence with tokens
 * @param atRiskMinor the money at risk, in minor units of the business's currency, the ranking key
 * @param count how many loans or receipts the finding is about
 * @param linkKind {@code loan}, {@code member} or {@code insights}: the screen behind it
 * @param linkId the loan or member, null for the insights page
 */
record Finding(
        String kind,
        String check,
        String severity,
        String template,
        long atRiskMinor,
        int count,
        String linkKind,
        UUID linkId) {

    /** A token: o officer (a staff user), l loan, m member, p product, b branch. */
    static final Pattern TOKEN =
            Pattern.compile("\\{([olmpb]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\}");

    /** Highest money at risk first; then high before medium before low; then the kind, so the order is stable. */
    static final Comparator<Finding> RANK = Comparator.comparingLong(Finding::atRiskMinor)
            .reversed()
            .thenComparingInt(f -> severityOrder(f.severity()))
            .thenComparing(Finding::kind)
            .thenComparing(Finding::template);

    static String officer(UUID id) {
        return token('o', id);
    }

    static String loan(UUID id) {
        return token('l', id);
    }

    static String member(UUID id) {
        return token('m', id);
    }

    static String product(UUID id) {
        return token('p', id);
    }

    static String branch(UUID id) {
        return token('b', id);
    }

    private static String token(char kind, UUID id) {
        return id == null ? "an unknown " + noun(kind) : "{" + kind + ":" + id + "}";
    }

    private static String noun(char kind) {
        return switch (kind) {
            case 'o' -> "officer";
            case 'l' -> "loan";
            case 'm' -> "member";
            case 'p' -> "product";
            default -> "branch";
        };
    }

    static int severityOrder(String severity) {
        return switch (severity) {
            case "high" -> 0;
            case "medium" -> 1;
            default -> 2;
        };
    }

    /** The tokens of the template, in the order they appear. */
    Set<String> tokens() {
        Set<String> out = new LinkedHashSet<>();
        Matcher m = TOKEN.matcher(template);
        while (m.find()) {
            out.add(m.group(1) + ":" + m.group(2));
        }
        return out;
    }

    /** The template with each token, {@code o:<uuid>}, replaced by what {@code as} gives for it. */
    String render(Function<String, String> as) {
        return render(template, as);
    }

    static String render(String text, Function<String, String> as) {
        Matcher m = TOKEN.matcher(text);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            m.appendReplacement(out, Matcher.quoteReplacement(as.apply(m.group(1) + ":" + m.group(2))));
        }
        m.appendTail(out);
        return out.toString();
    }
}
