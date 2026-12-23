package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.core.ai.AssistantModel.Call;
import com.rincoltech.bms.core.ai.AssistantModel.Found;
import com.rincoltech.bms.core.ai.AssistantModel.Message;
import com.rincoltech.bms.core.ai.AssistantModel.Reply;
import com.rincoltech.bms.core.ai.AssistantModel.Request;
import com.rincoltech.bms.core.ai.AssistantQuestions.Question;
import com.rincoltech.bms.core.ai.AssistantQuestions.Stopped;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Line;
import com.rincoltech.bms.lending.advisor.internal.AskFound.Step;
import com.rincoltech.bms.lending.advisor.internal.AskLookups.Args;
import com.rincoltech.bms.lending.advisor.internal.AskPrompt.Cannot;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * One question from the cleaned words to the lines that answer it (ADR-220). The model asks for lookups, our code runs them as the
 * signed-in person, and the model's final answer names lines by number. A number it was not given, or an answer of another shape,
 * is refused and asked for once more; after that, or when a limit is reached, the person reads the first line of each lookup.
 */
final class AskEngine {

    /** Lookups one question may run. */
    static final int LOOKUPS = 8;

    /** Turns of the model, the second try included. */
    static final int TURNS = 6;

    static final int LINES = 5;

    /** Fewer for a general question, read on a phone in the street: each line one fact, the rest behind its arrow. */
    static final int GENERAL_LINES = 4;

    private static final String GENERAL = "business_overview";

    /** Money that is owed to somebody already: when it was chosen, a general answer keeps it. */
    private static final String ALWAYS = "invested_ended";

    /** The person wants whole months or years beside each other, though one of them still runs. */
    private static final java.util.regex.Pattern WHOLE = java.util.regex.Pattern.compile(
            "\\b(?:whole|full|complete)\\b(?!\\s+(?:business|book|branch|company|amount|list))");

    private boolean whole;

    static final int MAX_TOKENS = 3000;

    /** What an earlier question of the conversation asked and what was told, in codes. */
    record Turn(String asked, String told) {}

    /**
     * @param kind {@code answered}, {@code cannot}, {@code plain} or {@code failed}
     * @param cannot why the records cannot answer, or null
     * @param reason a closed word for a plain or failed answer, else null
     * @param lookups the lookups that ran, in order
     * @param found what the lines they returned were about, chosen or not
     */
    record Outcome(
            String kind,
            List<Line> lines,
            Step step,
            Cannot cannot,
            String reason,
            List<String> lookups,
            Set<String> found) {

        /** The closed words of the lines shown: nothing of their text. */
        List<String> said() {
            List<String> out = new ArrayList<>();
            lines.forEach(l -> out.add(l.about().replaceAll("[^a-z_].*$", "").replaceAll("_+$", "")));
            if (cannot != null) {
                out.add("cannot_" + cannot.word());
            }
            return out;
        }
    }

    /**
     * What is told while a question is worked on.
     *
     * @param text what goes on now, or null
     * @param done what has just been finished, or null: only of a lookup that ran and returned, and once
     */
    record Work(String text, String done) {

        static Work now(String text) {
            return new Work(text, null);
        }

        static Work done(String done) {
            return new Work(null, done);
        }
    }

    /** Thrown by the progress callback when the person has left: nothing more is asked or read. */
    static final class Left extends RuntimeException {
        Left() {
            super("left", null, false, false);
        }
    }

    private final AskLookups lookups;
    private final AskCodes codes;
    private final ObjectMapper mapper;
    private final Consumer<Work> progress;

    private final Map<String, Line> lines = new LinkedHashMap<>();
    private final Map<String, Step> steps = new LinkedHashMap<>();
    private final List<Line> firsts = new ArrayList<>();
    private final List<String> ran = new ArrayList<>();
    private final Set<String> told = new HashSet<>();
    /** A lookup asked for again with the same inputs, and where its lines are: some models ask twice. */
    private final Map<String, String> answered = new java.util.HashMap<>();

    AskEngine(AskLookups lookups, AskCodes codes, ObjectMapper mapper, Consumer<Work> progress) {
        this.lookups = lookups;
        this.codes = codes;
        this.mapper = mapper;
        this.progress = progress;
    }

    Outcome ask(Question question, String sent, List<Turn> before) {
        List<Message> messages = new ArrayList<>();
        whole = WHOLE.matcher(sent).find();
        messages.add(Message.said(opening(sent, before)));
        String refusedBy = null;
        try {
            for (int turn = 1; turn <= TURNS; turn++) {
                Reply reply = question.turn(
                        new Request(AskPrompt.INSTRUCTIONS, AskPrompt.LOOKUPS, AskPrompt.SCHEMA, messages, MAX_TOKENS));
                if (reply.declined()) {
                    return plain("declined");
                }
                if (!reply.calls().isEmpty()) {
                    messages.add(Message.reply(reply));
                    messages.add(Message.found(run(reply.calls(), turn >= TURNS - 2)));
                    progress.accept(Work.now(AskPrompt.WEIGHING));
                    continue;
                }
                Object read = read(reply.answer());
                if (read instanceof Outcome outcome) {
                    return outcome;
                }
                if (refusedBy != null) {
                    return plain((String) read);
                }
                refusedBy = (String) read;
                messages.add(Message.reply(reply));
                messages.add(Message.said("That answer was refused: " + refusedBy.replace('_', ' ')
                        + ". Answer again with line numbers from the lookups of this question, or a word for cannot."));
            }
            return plain("turns");
        } catch (Stopped e) {
            return plain(e.reason());
        }
    }

    /** What the model reads first: the day, the branches by code, what was said before, and the question. */
    private String opening(String sent, List<Turn> before) {
        StringBuilder out = new StringBuilder("Today is ")
                .append(DateTimeFormatter.ofPattern("EEEE d MMMM yyyy", Locale.UK)
                        .format(lookups.reach().today()))
                .append(" (")
                .append(lookups.reach().today())
                .append("). Amounts are in ")
                .append(lookups.reach().currency())
                .append(". ");
        List<String> places = lookups.reach().branches().keySet().stream()
                .map(id -> codes.of('B', id))
                .toList();
        out.append(places.size() < 2 ? "There is one branch.\n" : "Branches: " + String.join(", ", places) + ".\n");
        if (lookups.chosen() != null) {
            out.append("The owner's screen shows branch ")
                    .append(codes.of('B', lookups.chosen()))
                    .append(
                            ": the question is about it, unless it names another branch or says all, or the whole business.\n");
        }
        if (!before.isEmpty()) {
            out.append("\nEarlier in this conversation:\n");
            before.forEach(t -> out.append("Asked: ")
                    .append(t.asked())
                    .append("\nTold: ")
                    .append(t.told())
                    .append('\n'));
        }
        return out.append("\nThe question: ").append(sent).toString();
    }

    private List<Found> run(List<Call> calls, boolean last) {
        List<Found> out = new ArrayList<>();
        for (Call c : calls) {
            if (ran.size() >= LOOKUPS) {
                out.add(new Found(c.id(), "No more lookups for this question. Answer with the lines you have.", true));
                continue;
            }
            // Tells the person what is being read, and stops here when they have left.
            progress.accept(Work.now(AskPrompt.progress(c.name())));
            try {
                AskPrompt.refuseUnused(c.name(), c.input());
                Args args = args(c.name(), c.input());
                String had = answered.get(c.name() + args);
                if (had != null) {
                    out.add(new Found(
                            c.id(), "You have this already, in the lines numbered " + had + ". Answer now.", false));
                    continue;
                }
                AskFound found = find(c.name(), args);
                ran.add(c.name());
                answered.put(c.name() + args, (char) ('a' + ran.size() - 1) + "1 and on");
                out.add(new Found(
                        c.id(), numbered(found) + (last ? "\nAnswer now with the lines you have." : ""), false));
                String done = AskPrompt.done(AskPrompt.progress(c.name()));
                if (told.add(done)) {
                    progress.accept(Work.done(done));
                }
            } catch (AskLookups.Unusable e) {
                out.add(new Found(c.id(), e.getMessage(), true));
            } catch (ApiException e) {
                out.add(new Found(
                        c.id(),
                        e.status() == HttpStatus.FORBIDDEN
                                ? "This person may not see that."
                                : "That could not be read with these inputs.",
                        true));
            }
        }
        return out;
    }

    private AskFound find(String name, Args a) {
        return switch (name) {
            case "business_overview" -> lookups.overview(a);
            case "income" -> lookups.income(a);
            case "months" -> lookups.months(a);
            case "late_loans" -> lookups.late(a);
            case "who_owes" -> lookups.owes(a);
            case "payments_due" -> lookups.due(a);
            case "payments_received" -> lookups.received(a);
            case "loans_given" -> lookups.given(a);
            case "one_borrower" -> lookups.borrower(a);
            case "loan_officers" -> lookups.officers(a);
            case "branches" -> lookups.branches(a);
            case "loans_ending" -> lookups.ending(a);
            case "loan_applications" -> lookups.applications(a);
            case "cash_ahead" -> lookups.cash(a);
            case "promises" -> lookups.promises(a);
            case "savings_and_investors" -> lookups.savings(a);
            case "loans_paid_off" -> lookups.finished(a);
            case "loans_to_watch" -> lookups.watched();
            default -> throw new AskLookups.Unusable("There is no such lookup.");
        };
    }

    /** The inputs, each checked: a code must be one of this conversation, a day a day. */
    private Args args(String lookup, JsonNode in) {
        // A question is about the branch on the screen unless it names another, or all of them.
        String named = text(in, "branch");
        UUID branch = named == null
                ? AskPrompt.takes(lookup, "branch") ? lookups.chosen() : null
                : named.equalsIgnoreCase(AskPrompt.ALL) ? null : code(in, "branch", 'B');
        return new Args(
                text(in, "when"),
                date(in, "from"),
                date(in, "to"),
                branch,
                code(in, "officer", 'O'),
                code(in, "member", 'M'),
                text(in, "order"),
                number(in, "limit"),
                number(in, "days"),
                amount(in),
                text(in, "measure"),
                number(in, "months"));
    }

    private static String text(JsonNode in, String field) {
        JsonNode n = in.path(field);
        return n.isString() && !n.asString().isBlank() ? n.asString().strip() : null;
    }

    private static Integer number(JsonNode in, String field) {
        JsonNode n = in.path(field);
        return n.isNumber() ? (int) Math.clamp(n.asLong(), -1_000_000L, 1_000_000L) : null;
    }

    private static Long amount(JsonNode in) {
        JsonNode n = in.path("amount");
        return n.isNumber() ? Math.clamp(n.asLong(), 0L, 1_000_000_000_000L) : null;
    }

    private static LocalDate date(JsonNode in, String field) {
        String t = text(in, field);
        try {
            return t == null ? null : LocalDate.parse(t);
        } catch (DateTimeParseException e) {
            throw new AskLookups.Unusable("Write " + field + " as YYYY-MM-DD.");
        }
    }

    private UUID code(JsonNode in, String field, char kind) {
        String t = text(in, field);
        if (t == null) {
            return null;
        }
        UUID id = codes.id(kind, t);
        if (id == null) {
            throw new AskLookups.Unusable("There is no " + field + " with that code in this conversation.");
        }
        if (kind == 'B' && !lookups.reach().branches().containsKey(id)) {
            // Empty for them is not empty: nothing may be said of a branch they cannot see.
            throw new AskLookups.Unusable("This person may not see that branch.");
        }
        return id;
    }

    /** The found lines with the numbers the model may name, a letter for each lookup, every person and place as a code. */
    private String numbered(AskFound found) {
        char letter = (char) ('a' + ran.size() - 1);
        StringBuilder out = new StringBuilder();
        int i = 0;
        for (Line l : found.lines()) {
            String id = letter + String.valueOf(++i);
            lines.put(id, l);
            out.append(id).append(": ").append(coded(l.text())).append('\n');
            l.rows().forEach(r -> out.append("  - ").append(coded(r.text())).append('\n'));
        }
        i = 0;
        for (Step s : found.steps()) {
            String id = "do_" + letter + (++i);
            steps.put(id, s);
            out.append(id).append(": ").append(coded(s.text())).append('\n');
        }
        if (!found.lines().isEmpty()
                && firsts.stream()
                        .noneMatch(l -> l.text().equals(found.lines().getFirst().text()))) {
            firsts.add(found.lines().getFirst());
        }
        return out.toString().strip();
    }

    private Set<String> found() {
        return lines.values().stream().map(Line::about).collect(java.util.stream.Collectors.toUnmodifiableSet());
    }

    List<String> ran() {
        return List.copyOf(ran);
    }

    String coded(String text) {
        return AskFound.render(text, codes::of);
    }

    /** The outcome, or the closed word of the rule that refused the answer. */
    private Object read(String answer) {
        JsonNode root;
        try {
            root = mapper.readTree(answer);
        } catch (RuntimeException e) {
            return "not_json";
        }
        JsonNode chosen = root == null || !root.isObject() ? null : root.get("lines");
        if (chosen == null || !chosen.isArray()) {
            return "schema";
        }
        List<Picked> picked = new ArrayList<>();
        Set<String> about = new HashSet<>();
        for (JsonNode n : chosen) {
            Line l = n.isString() ? lines.get(n.asString().strip()) : null;
            if (l == null) {
                return "unknown_line";
            }
            // The same sentence twice, or two wordings of one thing from one lookup, is shown once.
            char lookup = n.asString().strip().charAt(0);
            if (about.add(l.text()) && about.add(lookup + l.about())) {
                picked.add(new Picked(lookup, l));
            }
        }
        Cannot cannot = Cannot.of(root.path("cannot").asString("none"));
        if (cannot == Cannot.CASH_IN_HAND) {
            // Beside "I cannot see your cash", income or payments would be taken for it; and its own sentence says the
            // last.
            picked.removeIf(k ->
                    !k.line().about().startsWith("cash") || k.line().about().equals("cash_hand"));
        }
        if (picked.isEmpty() && cannot == null) {
            return "nothing_chosen";
        }
        compare(picked);
        boolean general = picked.stream().anyMatch(k -> GENERAL.equals(ran.get(k.lookup() - 'a')));
        int most = general ? GENERAL_LINES : LINES;
        for (int i = most; i < picked.size(); i++) {
            if (picked.get(i).line().about().equals(ALWAYS)) {
                picked.set(most - 1, picked.get(i));
            }
        }
        List<Line> out = told(picked.subList(0, Math.min(most, picked.size())));
        Step step = steps.get(root.path("step").asString("").strip());
        return new Outcome(cannot == null ? "answered" : "cannot", out, step, cannot, null, List.copyOf(ran), found());
    }

    /**
     * What several periods made stands side by side, and not as a paragraph for each; and beside the rows that set one period against
     * another, the sentence with the same figures is left out. A month or year that still runs stands beside the same days of the
     * earlier one, unless whole ones were asked for: then the rows say that it is not over.
     */
    private void compare(List<Picked> picked) {
        Set<Character> compared = new HashSet<>();
        picked.stream()
                .filter(k -> k.line().about().equals("change_net_income")
                        && k.line().sums() == null
                        && !k.line().rows().isEmpty())
                .forEach(k -> compared.add(k.lookup()));
        picked.removeIf(k -> k.line().sums() != null && compared.contains(k.lookup()));
        List<Picked> each = picked.stream().filter(k -> k.line().sums() != null).toList();
        if (each.size() < 2) {
            return;
        }
        List<Line> sides = each.stream().map(Picked::line).toList();
        Line all = AskLookups.together(
                whole ? sides : lookups.sameDays(sides),
                lookups.reach().currency(),
                lookups.reach().today());
        if (all != null) {
            picked.set(
                    picked.indexOf(each.getFirst()), new Picked(each.getFirst().lookup(), all));
            picked.removeAll(each.subList(1, each.size()));
        }
    }

    /** A line and the letter of the lookup it came from. */
    record Picked(char lookup, Line line) {}

    /** The lines as they are read one after another: a short form only where the lines before it make it say the same. */
    static List<Line> told(List<Picked> picked) {
        List<Line> out = new ArrayList<>();
        Picked previous = null;
        boolean named = false;
        for (Picked p : picked) {
            boolean goesOn = previous != null && previous.lookup() == p.lookup();
            named &= goesOn;
            Line l = p.line();
            boolean brief = l.brief() != null
                    && goesOn
                    && (l.after().equals(AskFound.NAMED)
                            ? named
                            : l.after().endsWith("_")
                                    ? previous.line().about().startsWith(l.after())
                                    : previous.line().about().equals(l.after()));
            boolean covered = goesOn && previous.line().cover().equals(l.cover());
            out.add(brief ? l.shortened() : covered ? l.covered() : l);
            named |= !brief && l.names();
            previous = p;
        }
        return List.copyOf(out);
    }

    /** Our own choice when the model gave none: the first line of each lookup, which is its plain answer. */
    private Outcome plain(String reason) {
        return new Outcome(
                firsts.isEmpty() ? "failed" : "plain",
                List.copyOf(firsts.subList(0, Math.min(LINES, firsts.size()))),
                null,
                null,
                reason,
                List.copyOf(ran),
                found());
    }
}
