package com.rincoltech.bms.lending.advisor.internal;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What one lookup of the assistant found (issue #1393, ADR-216): whole sentences, each true by itself, that our code wrote from the
 * records. A model may choose lines and put them in order; it can write none and change none. In a text every person, branch, loan
 * and typed name is a token, <code>{M:&lt;uuid&gt;}</code>, that becomes a code for the model ({@link AskCodes}) and a name for the
 * screen.
 *
 * @param lines the first is the plain answer of the lookup, shown when no answer can be made of them
 * @param steps things to do next that fit what was found: an action, never a claim
 */
record AskFound(List<Line> lines, List<Step> steps) {

    static final Pattern TOKEN =
            Pattern.compile("\\{([MOBLPE]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\}");

    AskFound {
        lines = List.copyOf(lines);
        steps = List.copyOf(steps);
    }

    /**
     * Where a line or step leads: {@code loan} with its id, or a screen of the app.
     *
     * @param screen {@code loan}, {@code member}, {@code late}, {@code insights}, {@code performance}, {@code loans} or {@code
     *     investments}
     */
    record Link(String screen, UUID id) {

        static Link to(String screen) {
            return new Link(screen, null);
        }

        static Link loan(UUID id) {
            return id == null ? null : new Link("loan", id);
        }
    }

    static final String NAMED = "";

    /** What is said about these names the person or the days of its lookup, also where there is no short form of it. */
    static final java.util.Set<String> NAMES = java.util.Set.of("due", "paid", "lent", "person", "expenses");

    /** One entry of a list line, true by itself. */
    record Row(String text, Link link) {}

    /**
     * @param about lines that say the same thing in two ways share it, and only the first chosen is shown
     * @param text a whole sentence, or the heading of {@code rows}
     * @param brief the same without the person, days or branch, or null when there is no shorter way
     * @param after what the short form leans on, so that the order a model picks can never make it say something else: {@link
     *     #NAMED} (a line of the same lookup, shown just before with nothing between, gave the person or the days in full), or the
     *     {@code about} of the line that must stand straight before it, a whole family when it ends in an underscore
     */
    record Line(String about, String text, String brief, String after, List<Row> rows, Link link) {

        Line {
            rows = List.copyOf(rows);
        }

        /** Its whole text gives the person or the days that a short form after it leaves out. */
        boolean names() {
            return NAMES.contains(about) || (brief != null && NAMED.equals(after));
        }

        Line shortened() {
            return new Line(about, brief, null, null, rows, link);
        }
    }

    record Step(String text, Link link) {}

    static String token(char kind, UUID id) {
        return "{" + kind + ":" + id + "}";
    }

    /** {@code text} with each token put through {@code as}, which gets the kind and the id as {@code M:<uuid>}. */
    static String render(String text, Function<String, String> as) {
        Matcher m = TOKEN.matcher(text);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            m.appendReplacement(out, Matcher.quoteReplacement(as.apply(m.group(1) + ":" + m.group(2))));
        }
        m.appendTail(out);
        return out.toString();
    }

    /** Collects a lookup's lines in the order they matter. */
    static final class Builder {

        private final List<Line> lines = new ArrayList<>();
        private final List<Step> steps = new ArrayList<>();

        Builder say(String about, String text) {
            return say(about, text, null, null);
        }

        Builder say(String about, String text, Link link) {
            return say(about, text, null, link);
        }

        Builder say(String about, String text, String brief, Link link) {
            return say(about, text, brief, NAMED, link);
        }

        Builder say(String about, String text, String brief, String after, Link link) {
            lines.add(new Line(about, text, brief, after, List.of(), link));
            return this;
        }

        Builder list(String about, String heading, String brief, List<Row> rows) {
            if (!rows.isEmpty()) {
                lines.add(new Line(about, heading, brief, NAMED, rows, null));
            }
            return this;
        }

        Builder list(String about, String heading, List<Row> rows) {
            return list(about, heading, null, rows);
        }

        Builder step(String text, Link link) {
            steps.add(new Step(text, link));
            return this;
        }

        AskFound done() {
            return new AskFound(lines, steps);
        }
    }
}
