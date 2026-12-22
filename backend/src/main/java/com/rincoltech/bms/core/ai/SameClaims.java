package com.rincoltech.bms.core.ai;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.UnaryOperator;
import java.util.regex.MatchResult;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Whether a line that rewrites one of our own sentences still makes the same claims (issue #1375, ADR-212): the weekly note on
 * loans to watch, Where money is leaking and the profit's Explain this. Both texts are cut at their numbers, and
 *
 * <ul>
 *   <li>the numbers are the same, in the same order, none left out: a figure that is dropped moves the next words to another
 *       figure;
 *   <li>the same words stand after each number up to the next comma, stop or "and", and the same before the next number, but
 *       for a short list of words that claim nothing ({@link #NEUTRAL}) and a few that mean the same ({@link #SAME}). A label,
 *       a period, a loss or an "above" that moves to another figure is then missing in one place and extra in another, and a
 *       word our sentence did not use is refused, be it a new direction, a cause or a judgement;
 *   <li>the codes, such as {@code Officer A}, are the same.
 * </ul>
 *
 * <p>It knows no template and no figure's meaning. A true line worded in a way it cannot follow is refused too, which only costs
 * our own sentence being shown.
 */
public final class SameClaims {

    private static final Pattern NUMBER = Pattern.compile("\\d+(?:,\\d{3})*(?:\\.\\d+)?");
    private static final Pattern WORD = Pattern.compile("\\p{L}+");

    /** Where the words about one number end and those about the next begin. */
    private static final Pattern BREAK =
            Pattern.compile("(?i)[,;:.()]|\\b(?:and|but|while|whereas|against|compared|versus)\\b");

    /** A minus on a figure: our sentences never hold one, a loss is told in words. */
    private static final Pattern SIGN =
            Pattern.compile("(?i)[-\u2010\u2011\u2212]\\s*(?:UGX|\\d)|UGX\\s*[-\u2010\u2011\u2212]|\\bminus\\b");

    /** Words that say nothing about a figure. No direction, comparison, negation, cause or judgement may be added here. */
    private static final Set<String> NEUTRAL = Set.of(
            "a",
            "an",
            "the",
            "is",
            "are",
            "was",
            "were",
            "being",
            "has",
            "have",
            "had",
            "it",
            "its",
            "that",
            "this",
            "which",
            "of",
            "on",
            "in",
            "at",
            "for",
            "to",
            "by",
            "with",
            "and",
            "then",
            "there",
            "their",
            "them",
            "they",
            "s",
            "ugx",
            "still",
            "already",
            "now",
            "loan",
            "loans",
            "came",
            "come",
            "worth",
            "totalling",
            "totaling",
            "leaving",
            "while",
            "when",
            "out");

    /** Words of our sentence a line may leave out, but not bring in. */
    private static final Set<String> OPTIONAL = Set.of("so", "all");

    /** Words that mean the same in these sentences. The value is what both are read as. */
    private static final Map<String, String> SAME = Map.of(
            "gave", "given",
            "issued", "given",
            "compared", "against",
            "versus", "against",
            "instalment", "one");

    private SameClaims() {}

    /**
     * @param line the rewritten line, its codes as they were given
     * @param source our own sentence, with the same codes
     * @param code matches a code: its letters and digits are neither words nor numbers
     * @param canon puts wordings that say the same into one, on either text with its codes taken out
     * @return the rule the line breaks, or null
     */
    public static String broken(String line, String source, Pattern code, UnaryOperator<String> canon) {
        if (!codes(line, code).equals(codes(source, code))) {
            return "code_missing";
        }
        if (SIGN.matcher(line).find() && !SIGN.matcher(source).find()) {
            return "dash_or_sign";
        }
        List<Part> told = parts(line, code, canon);
        List<Part> ours = parts(source, code, canon);
        if (!told.stream()
                .map(Part::number)
                .toList()
                .equals(ours.stream().map(Part::number).toList())) {
            return "figures_differ";
        }
        for (int i = 0; i < ours.size(); i++) {
            if (!same(told.get(i).before(), ours.get(i).before())
                    || !same(told.get(i).after(), ours.get(i).after())) {
                return "figure_not_tied";
            }
        }
        return null;
    }

    private static boolean same(Set<String> told, Set<String> ours) {
        return ours.containsAll(told) && ours.stream().allMatch(w -> told.contains(w) || OPTIONAL.contains(w));
    }

    private static Set<String> codes(String text, Pattern code) {
        return code.matcher(text).results().map(MatchResult::group).collect(Collectors.toSet());
    }

    /** One number, or null after the last, with the claiming words that stand before and after it. */
    private record Part(Set<String> before, String number, Set<String> after) {}

    private static List<Part> parts(String text, Pattern code, UnaryOperator<String> canon) {
        String t = canon.apply(code.matcher(text).replaceAll(" ").replaceAll("\\s+", " "));
        List<Part> out = new ArrayList<>();
        Matcher m = NUMBER.matcher(t);
        int from = 0;
        String number = null;
        Set<String> before = Set.of();
        while (m.find()) {
            String gap = t.substring(from, m.start());
            int cut = number == null ? 0 : endOfClause(gap);
            if (number != null) {
                out.add(new Part(before, number, words(gap.substring(0, cut))));
            }
            before = words(gap.substring(cut));
            number = m.group().replace(",", "") + (t.startsWith("%", m.end()) ? "%" : "");
            from = m.end();
        }
        String rest = t.substring(from);
        int cut = number == null ? 0 : endOfClause(rest);
        if (number != null) {
            out.add(new Part(before, number, words(rest.substring(0, cut))));
        }
        out.add(new Part(words(rest.substring(cut)), null, Set.of()));
        return out;
    }

    private static int endOfClause(String gap) {
        Matcher m = BREAK.matcher(gap);
        return m.find() ? m.start() : gap.length();
    }

    private static Set<String> words(String text) {
        return WORD.matcher(text.toLowerCase(Locale.ROOT))
                .results()
                .map(r -> SAME.getOrDefault(r.group(), r.group()))
                .filter(w -> !NEUTRAL.contains(w))
                .collect(Collectors.toSet());
    }
}
