package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.lending.advisor.internal.AskEngine.Outcome;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Line;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Link;
import com.rincoltech.bms.lending.advisor.internal.AskPrompt.Cannot;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;

/**
 * An outcome as the person reads it (ADR-220): the names put back for the codes, here and only here, and the small lines that belong
 * under an answer. Names go into the finished sentence last and are never read again, so a name that looks like a token or an order
 * stays a name.
 */
final class AskShown {

    static final String PLAIN = "I could not put a full answer together. This is what your records say:";
    static final String FAILED = "I could not get an answer just now. Try again in a moment, or open the screen below.";

    static final String PART = "That is all I can find about it in your records.";

    private AskShown() {}

    record ShownRow(String text, Link link) {}

    /** @param table the first rows as a table, which then stand in {@code rows} no more; or null */
    record ShownLine(String text, List<ShownRow> rows, Link link, AskFound.Table table) {}

    /**
     * @param before a sentence of ours over the lines, or null
     * @param after one under them, or null: at most one of the two
     * @param notes small lines under the answer
     */
    record Shown(String before, String after, Link link, List<ShownLine> lines, ShownRow step, List<String> notes) {

        @Override
        public String toString() {
            return "Shown[lines=" + lines.size() + "]";
        }
    }

    /**
     * @param q the question as it was read: what was left out or read as another word, for this person alone
     * @param everything whether the person sees the whole business: else a name that was not found may be somewhere they cannot see
     * @param names what the person reads for the ids; one that is missing gets a neutral word
     */
    static Shown of(
            Outcome o,
            AskQuestion.Cleaned q,
            boolean everything,
            AskCodes codes,
            Function<Collection<UUID>, Map<UUID, String>> names) {
        List<String> unknown = q.unknown();
        Set<UUID> ids = new HashSet<>();
        o.lines().forEach(l -> {
            collect(l.text(), ids);
            l.rows().forEach(r -> collect(r.text(), ids));
        });
        if (o.step() != null) {
            collect(o.step().text(), ids);
        }
        ids.removeAll(codes.typed().keySet());
        Map<UUID, String> known = new HashMap<>(names.apply(ids));
        known.putAll(codes.typed());
        UnaryOperator<String> put = t ->
                AskFound.render(t, token -> known.getOrDefault(UUID.fromString(token.substring(2)), neutral(token)));

        List<ShownLine> lines = new ArrayList<>();
        for (Line l : o.lines()) {
            AskFound.Table t = l.table();
            lines.add(new ShownLine(
                    put.apply(l.shown()),
                    l.rows().stream()
                            .skip(t == null ? 0 : t.rows().size())
                            .map(r -> new ShownRow(put.apply(r.text()), r.link()))
                            .toList(),
                    t == null ? l.link() : l.rows().get(t.rows().size() - 1).link(),
                    t == null
                            ? null
                            : new AskFound.Table(
                                    put.apply(t.title()),
                                    t.heads().stream().map(put).toList(),
                                    t.rows())));
        }
        String before = null;
        Link link = null;
        if (o.cannot() == Cannot.NAME_NOT_FOUND) {
            String among = everything
                    ? "among your borrowers, staff or branches."
                    : "among the borrowers, staff and branches you can see.";
            before = unknown.isEmpty()
                    ? "I could not find that name " + among
                    : "I could not find \""
                            + String.join(" ", unknown.stream().limit(4).toList())
                            + "\" " + among + " Who do you mean? Type the name as it is in BMS.";
            link = o.cannot().link;
        } else if (o.cannot() != null) {
            before = o.cannot().text;
            link = o.cannot().link;
        } else if (o.kind().equals("plain")) {
            before = PLAIN;
        } else if (o.kind().equals("failed")) {
            before = FAILED;
            link = Link.to("insights");
        }
        List<String> notes = new ArrayList<>();
        if (!unknown.isEmpty() && o.cannot() != Cannot.NAME_NOT_FOUND) {
            notes.add("I left out a word I do not know: "
                    + String.join(", ", unknown.stream().distinct().limit(4).toList()) + ".");
        }
        q.read().entrySet().stream()
                .limit(3)
                .forEach(e -> notes.add("I read \"" + e.getKey() + "\" as \"" + e.getValue() + "\"."));
        if (q.number()) {
            notes.add("I left out a number, as it could be a phone or ID number.");
        }
        // What figures leave out is said once, however many lines it is true of.
        o.lines().stream()
                .map(Line::note)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .forEach(notes::add);
        if (!lines.isEmpty()) {
            notes.add("From your records now. Penalties are not counted in what is owed. Check before you act.");
        }
        if (!lines.isEmpty() && o.cannot() == Cannot.NOT_RECORDED) {
            // Over lines that do say something, "I cannot find that" would be wrong.
            before = PART;
        } else if (!lines.isEmpty() && o.cannot() == Cannot.UNCLEAR) {
            before = null;
        }
        boolean under =
                before != null && o.cannot() != null && AskPrompt.AFTER.contains(o.cannot()) && !lines.isEmpty();
        return new Shown(
                under ? null : before,
                under ? before : null,
                link,
                List.copyOf(lines),
                o.step() == null
                        ? null
                        : new ShownRow(put.apply(o.step().text()), o.step().link()),
                List.copyOf(notes));
    }

    private static void collect(String text, Set<UUID> ids) {
        Matcher m = AskFound.TOKEN.matcher(text);
        while (m.find()) {
            ids.add(UUID.fromString(m.group(2)));
        }
    }

    private static String neutral(String token) {
        return switch (token.charAt(0)) {
            case 'M' -> "a member";
            case 'O' -> "a loan officer";
            case 'B' -> "a branch";
            case 'L' -> "a loan";
            case 'P' -> "a loan product";
            default -> "one kind of expense";
        };
    }

    /** What the next question of the conversation is told was said, in codes. */
    static String told(Outcome o, UnaryOperator<String> coded) {
        StringBuilder out = new StringBuilder();
        if (o.cannot() != null) {
            out.append("cannot: ").append(o.cannot().word()).append(". ");
        }
        for (Line l : o.lines()) {
            out.append(coded.apply(l.text())).append(' ');
            l.rows().forEach(r -> out.append(coded.apply(r.text())).append("; "));
        }
        return out.length() == 0 ? "nothing" : out.toString().strip();
    }

    static String asText(Shown s) {
        StringBuilder out = new StringBuilder();
        if (s.before() != null) {
            out.append(s.before()).append('\n');
        }
        for (ShownLine l : s.lines()) {
            out.append(l.text()).append('\n');
            if (l.table() != null) {
                out.append("  | ").append(String.join(" | ", l.table().heads())).append('\n');
                l.table()
                        .rows()
                        .forEach(c -> out.append("  | ")
                                .append(c.label())
                                .append(" | ")
                                .append(String.join(" | ", c.amounts()))
                                .append('\n'));
            }
            l.rows().forEach(r -> out.append("  - ").append(r.text()).append('\n'));
        }
        if (s.after() != null) {
            out.append(s.after()).append('\n');
        }
        if (s.step() != null) {
            out.append("Next: ").append(s.step().text()).append('\n');
        }
        s.notes().forEach(n -> out.append("(").append(n).append(")\n"));
        return out.toString().strip();
    }
}
