package com.rincoltech.bms.lending.advisor.internal;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What one lookup of the assistant found (issue #1393, ADR-220): whole sentences, each true by itself, that our code wrote from the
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
     * @param branch the branch a list of late loans is of, or null; {@code officer} the same
     */
    record Link(String screen, UUID id, UUID branch, UUID officer) {

        Link(String screen, UUID id) {
            this(screen, id, null, null);
        }

        static Link to(String screen) {
            return new Link(screen, null);
        }

        /** The late loans that a line counted: of the same branch and officer, so the list and the figure agree. */
        static Link late(UUID branch, UUID officer) {
            return new Link("late", null, branch, officer);
        }

        static Link loan(UUID id) {
            return id == null ? null : new Link("loan", id);
        }
    }

    static final String NAMED = "";

    /** What is said about these names the person or the days of its lookup, also where there is no short form of it. */
    static final java.util.Set<String> NAMES = java.util.Set.of("due", "paid", "lent", "person", "expenses");

    /**
     * What the records behind a line do not hold, said in the line itself (ADR-220 decision 3). A lookup gives its cover once and
     * {@link Builder} puts it into every line, so no sentence can be written that forgets it.
     *
     * @param place the part of the business this person sees, for example {@code in the branches you can see}, or null for all of it
     * @param since for days before BMS held the whole book, the sentence that says from when it does, or null
     * @param branch the one branch that was counted, or null: what stands beside a figure is taken from here, never from the screen
     * @param beside where the sides of a comparison are not of one branch, the branch of each, null for all of them; else empty
     */
    record Cover(String place, String since, UUID branch, List<UUID> beside) {

        Cover(String place, String since, UUID branch) {
            this(place, since, branch, List.of());
        }

        static final Cover ALL = new Cover(null, null, null);

        /** {@code sentence} said of no more than the records hold. */
        String lead(String sentence) {
            String before = (since == null ? "" : "as far as BMS knows, ") + (place == null ? "" : place + ", ");
            if (before.isEmpty()) {
                return sentence;
            }
            boolean word = sentence.length() > 1
                    && Character.isUpperCase(sentence.charAt(0))
                    && !Character.isUpperCase(sentence.charAt(1));
            return Character.toUpperCase(before.charAt(0))
                    + before.substring(1)
                    + (word ? Character.toLowerCase(sentence.charAt(0)) + sentence.substring(1) : sentence);
        }

        /** The same with the day the records start: after a sentence, before the heading of a list. */
        String whole(String sentence, boolean heading) {
            return since == null
                    ? lead(sentence)
                    : heading ? since + " " + lead(sentence) : lead(sentence) + " " + since;
        }
    }

    /**
     * Words that would deny what the records cannot see, or tell a part as the whole: where one stands, the line always says how far
     * it goes.
     */
    private static final Pattern DENIES =
            Pattern.compile("(?i)\\b(?:no|none|nothing|nobody|never|not|first|only|all|every|last payment)\\b");

    /**
     * Two or three periods or branches as a small table for the screen: the first {@code rows.size()} rows of its line say the same in
     * words, for the model and for whoever reads the answer as text.
     *
     * @param title what stands over it in place of the line's text, which names the sides again
     * @param heads what each column is of, once
     */
    record Table(String title, List<String> heads, List<Cells> rows) {

        Table {
            heads = List.copyOf(heads);
            rows = List.copyOf(rows);
        }
    }

    /** @param amounts one for each head, without the currency; a loss has a minus before it */
    record Cells(String label, List<String> amounts) {}

    /** One entry of a list line, true by itself. */
    record Row(String text, Link link) {}

    /**
     * @param about lines that say the same thing in two ways share it, and only the first chosen is shown
     * @param text a whole sentence, or the heading of {@code rows}, with its cover
     * @param figure the amount the line is about with a word or two, to stand large over the answer it begins, or null
     * @param bare the same without the cover
     * @param brief the same without the person, days or branch, or null when there is no shorter way
     * @param after what the short form leans on, so that the order a model picks can never make it say something else: {@link
     *     #NAMED} (a line of the same lookup, shown just before with nothing between, gave the person or the days in full), or the
     *     {@code about} of the line that must stand straight before it, a whole family when it ends in an underscore
     * @param note what the figures of the line leave out, said once in the small print under the whole answer, or null
     * @param sums what a period made, on the line that tells it, so that two periods can stand side by side; else null
     * @param table the first of its rows as a table for the screen, or null
     */
    record Line(
            String about,
            String text,
            String bare,
            Cover cover,
            String brief,
            String after,
            List<Row> rows,
            Link link,
            String figure,
            String note,
            Sums sums,
            Table table) {

        Line {
            rows = List.copyOf(rows);
        }

        Line(
                String about,
                String text,
                String bare,
                Cover cover,
                String brief,
                String after,
                List<Row> rows,
                Link link,
                String figure) {
            this(about, text, bare, cover, brief, after, rows, link, figure, null, null, null);
        }

        private Line with(String about, String figure, String note, Sums sums) {
            return new Line(about, text, bare, cover, brief, after, rows, link, figure, note, sums, table);
        }

        /** What the screen shows over the rows: a table names its sides itself. */
        String shown() {
            return table == null ? text : text.equals(bare) ? table.title() : cover.whole(table.title(), true);
        }

        /** Its whole text gives the person or the days that a short form after it leaves out. */
        boolean names() {
            return NAMES.contains(about) || (brief != null && NAMED.equals(after));
        }

        /** The short form. The line before it told the cover, which is told again only where this one denies something. */
        Line shortened() {
            return as(brief);
        }

        /** The whole form after a line of the same lookup that told the same cover. */
        Line covered() {
            return as(bare);
        }

        private Line as(String said) {
            return new Line(
                    about,
                    DENIES.matcher(said).find() ? cover.lead(said) : said,
                    said,
                    cover,
                    null,
                    null,
                    rows,
                    link,
                    figure,
                    note,
                    sums,
                    table);
        }
    }

    /**
     * What was earned and spent in some days.
     *
     * @param when the days in a few words, {@code November 2026} or {@code 1 to 23 December}
     * @param branch the branch asked about, or null for all
     */
    record Sums(
            java.time.LocalDate from,
            java.time.LocalDate to,
            String when,
            UUID branch,
            long earnedMinor,
            long spentMinor,
            long lostMinor,
            long recoveredMinor) {

        /** The branch as a token, or "". */
        String where() {
            return branch == null ? "" : token('B', branch);
        }

        long leftMinor() {
            return earnedMinor - spentMinor - lostMinor + recoveredMinor;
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
        private final Cover cover;

        Builder(Cover cover) {
            this.cover = cover;
        }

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
            lines.add(new Line(about, cover.whole(text, false), text, cover, brief, after, List.of(), link, null));
            return this;
        }

        /** What is true whatever the records hold: advice, or what this person may not see. */
        Builder plain(String about, String text) {
            return plain(about, text, null);
        }

        Builder plain(String about, String text, Link link) {
            lines.add(new Line(about, text, text, Cover.ALL, null, null, List.of(), link, null));
            return this;
        }

        /** A line of another lookup as it stands, with its own cover. */
        Builder take(String about, Line l) {
            lines.add(l.with(about, l.figure(), l.note(), l.sums()));
            return this;
        }

        Builder list(String about, String heading, String brief, List<Row> rows) {
            if (!rows.isEmpty()) {
                lines.add(new Line(about, cover.whole(heading, true), heading, cover, brief, NAMED, rows, null, null));
            }
            return this;
        }

        Builder list(String about, String heading, List<Row> rows) {
            return list(about, heading, null, rows);
        }

        /** The figure of the line just added. */
        Builder figure(String figure) {
            Line l = lines.removeLast();
            lines.add(l.with(l.about(), figure, l.note(), l.sums()));
            return this;
        }

        /** What the line just added leaves out: one sentence, or null for nothing. */
        Builder note(String note) {
            Line l = lines.removeLast();
            lines.add(l.with(l.about(), l.figure(), note, l.sums()));
            return this;
        }

        Builder sums(Sums sums) {
            Line l = lines.removeLast();
            lines.add(l.with(l.about(), l.figure(), l.note(), sums));
            return this;
        }

        /** The first rows of the line just added, as a table. */
        Builder table(Table table) {
            Line l = lines.removeLast();
            lines.add(new Line(
                    l.about(),
                    l.text(),
                    l.bare(),
                    l.cover(),
                    l.brief(),
                    l.after(),
                    l.rows(),
                    l.link(),
                    l.figure(),
                    l.note(),
                    l.sums(),
                    table));
            return this;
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
