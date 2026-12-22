package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.lending.insights.LendingPerformance.Figures;
import com.rincoltech.bms.lending.insights.LendingPerformance.Officer;
import com.rincoltech.bms.lending.insights.LendingPerformance.PeriodFacts;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.ToLongFunction;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Whether a sentence of Explain this says only what the figures say (issue #1375, ADR-212). It reads the sentence from left to
 * right as a list of things it knows, a figure's name, an officer, an amount, a direction, "from", "to", "by", "against", and
 * ties every amount to one figure of one period:
 *
 * <ul>
 *   <li>"rose by X" is that figure's change, and the change went that way;
 *   <li>"to X", "of X" or "was X" is the figure of this period, "from X", "against X" or "X before" that of the period before;
 *   <li>a loss is told as a loss, with its minus or in words, and nothing else is;
 *   <li>"no X" and "nothing written off" mean a figure of zero, in "either period" twice;
 *   <li>a reason, "the most" and "worth a look" are said only where our own code found one ({@link #findings}), and the first
 *       reason told is the main one.
 * </ul>
 *
 * <p>Any word it does not know refuses the sentence. That is meant: a superlative, "for the first time" or an opinion of an
 * officer has no figure to be held against, and a refusal only costs the fixed sentences being shown.
 */
final class ExplainClaims {

    /** A figure in the units it is told in: whole amounts are compared in minor units, so {@code scale} is 100 for cents. */
    private record Fact(Long now, Long before) {

        long change() {
            return now - before;
        }
    }

    private enum Role {
        NOW,
        BEFORE,
        CHANGE
    }

    /** One known thing: {@code kind} is its group in {@link #tokens}. */
    private record Token(String kind, String text) {}

    /** The names of the business's own figures, as a sentence may write them, longest first. */
    private static final Map<String, String> NAMES = names();

    private static Map<String, String> names() {
        Map<String, String> m = new java.util.LinkedHashMap<>();
        m.put("gross", "gross income(?: \\(interest, fees and penalties\\)| from interest, fees and penalties)?");
        m.put("net", "net income");
        m.put("interest", "interest(?: collected)?");
        m.put("fees", "fees(?: collected)?");
        m.put("penalties", "penalties(?: collected)?");
        m.put(
                "recovered",
                "(?:recoveries|recovered)(?: (?:on|from) (?:loans written off earlier|earlier write-offs|loans written off before))?");
        m.put("writtenoff", "(?:loans )?written off|write-offs?");
        m.put("loans", "loans lent out|number of loans(?: lent out)?|loans were (?:lent out|made)");
        m.put("lent", "(?:the )?(?:money |amount )?(?:was )?lent out|lending(?: out)?");
        m.put("cash", "cash collected");
        m.put("collected", "collected|collecting");
        m.put("arrears", "(?:loans in )?arrears");
        m.put("active", "active loans");
        m.put("expenses", "expenses");
        return m;
    }

    private static final Set<String> OFFICERS_OWN = Set.of("cash", "arrears", "active");

    /** Words that claim nothing about a figure. No direction, comparison, superlative or judgement may be added here. */
    private static final Set<String> NEUTRAL = Set.of(
            "a",
            "an",
            "the",
            "is",
            "are",
            "was",
            "were",
            "has",
            "have",
            "it",
            "its",
            "this",
            "that",
            "which",
            "these",
            "they",
            "in",
            "on",
            "with",
            "and",
            "or",
            "of",
            "at",
            "as",
            "s",
            "loan",
            "loans",
            "there",
            "where",
            "went",
            "came",
            "come",
            "brought",
            "stand",
            "stands",
            "stood",
            "reached",
            "holding",
            "holds",
            "hold",
            "across",
            "spread",
            "collectively",
            "now",
            "still",
            "only",
            "mainly",
            "period",
            "end",
            "money",
            "amount",
            "shown",
            "separately",
            "kind",
            "total",
            "totalled",
            "while",
            "whereas",
            "but",
            "although",
            "though",
            "even",
            "however",
            "leaving",
            "moved",
            "under",
            "within",
            "alongside",
            "then",
            "also",
            "each",
            "respectively",
            "worth",
            "cover",
            "appeared",
            "includes",
            "include",
            "for",
            "than",
            "all",
            "principal",
            "coming",
            "back",
            "repaid",
            "officer",
            "officers");

    private static String tokens() {
        StringBuilder out = new StringBuilder(
                "(?<skip>as well|(?:so (?:it|this) )?(?:is|are) not income|(?:because|as|so|but) (?:it|this|cash collected) includes principal(?: coming back| repaid)?"
                        + "|on (?:earlier write-offs|loans written off earlier)|at the end of the period(?! before))"
                        + "|(?<officer>officer [a-z]\\b)"
                        + "|(?<money>(?:-|minus |(?:a )?(?:net )?loss of )?@currency@ \\d+(?:,\\d{3})*(?:\\.\\d+)?)"
                        + "|(?<percent>\\(?\\d+(?:,\\d{3})* percent\\)?)"
                        + "|(?<count>\\d+(?:,\\d{3})*)"
                        + "|(?<loss>(?:a )?(?:net )?loss\\b)"
                        + "|(?<either>\\b(?:in )?(?:either|both) periods?\\b)"
                        + "|(?<earlier>\\b(?:(?:in|on) the )?(?:period before|previous period)\\b|\\bbefore\\b)"
                        + "|(?<fresh>\\bnew this period\\b)"
                        + "|(?<most>\\bthe most\\b)|(?<look>\\bworth a look\\b)"
                        + "|(?<because>\\b(?:because|driven (?:mainly )?by|as (?=\\w+(?: \\w+)? (?:went|rose|fell|dropped))))"
                        + "|(?<so>\\bso\\b)");
        NAMES.forEach((name, pattern) -> out.append("|(?<n")
                .append(name)
                .append(">\\b(?:")
                .append(pattern)
                .append(")\\b)"));
        return out.append(
                        "|(?<up>\\b(?:rose|risen|rises|rising|rise|up|increased|increase|increasing|grew|higher|improved)\\b)")
                .append(
                        "|(?<down>\\b(?:fell|fallen|falls|falling|fall|down|dropped|drop|dropping|decreased|decrease|lower)\\b)")
                .append("|(?<same>\\b(?:stayed|unchanged|no change|the same(?: number)?(?: as)?)\\b)")
                .append("|(?<none>\\b(?:no|none|nothing)\\b)")
                .append("|(?<by>\\bby\\b)|(?<to>\\bto\\b)")
                .append("|(?<against>\\b(?:from|against|compared with|instead of|versus)\\b)")
                .append("|(?<stop>[,;:.()])")
                .append("|(?<word>[\\p{L}]+)|(?<other>\\S)")
                .toString();
    }

    private static final Pattern GROUP = Pattern.compile("\\(\\?<([a-z]+)>");
    private static final List<String> KINDS =
            GROUP.matcher(tokens()).results().map(r -> r.group(1)).toList();

    private final Map<String, Fact> facts = new HashMap<>();
    private final List<Officer> people;
    private final Pattern token;
    private final String currency;
    private final int decimals;

    ExplainClaims(PeriodFacts f) {
        Figures n = f.now();
        Figures b = f.before();
        people = f.officers().subList(0, Math.min(f.officers().size(), 26));
        currency = f.currency().toLowerCase(Locale.ROOT);
        token = Pattern.compile(tokens().replace("@currency@", Pattern.quote(currency)));
        decimals = com.rincoltech.bms.kernel.Money.exponent(f.currency());
        put("interest", n.interestMinor(), b.interestMinor());
        put("fees", n.feesMinor(), b.feesMinor());
        put("penalties", n.penaltiesMinor(), b.penaltiesMinor());
        put("gross", n.grossMinor(), b.grossMinor());
        put("recovered", n.recoveredMinor(), b.recoveredMinor());
        put("writtenoff", n.writtenOffMinor(), b.writtenOffMinor());
        put("expenses", n.expensesMinor(), b.expensesMinor());
        put("net", n.netMinor(), b.netMinor());
        put("cash", n.collectedMinor(), b.collectedMinor());
        put("lent", n.disbursedMinor(), b.disbursedMinor());
        put("loans", n.disbursedLoans(), b.disbursedLoans());
        if (f.arrearsEndMinor() == null) {
            put("arrears", f.arrearsNowMinor(), null);
        } else {
            put("arrears", f.arrearsEndMinor(), f.arrearsBeforeEndMinor());
            // A past period ended with other arrears than today's: then "now" says which is meant.
            if (f.arrearsEndMinor() != f.arrearsNowMinor()) {
                put("arrears now", f.arrearsNowMinor(), null);
            }
        }
        put("inarrears", f.arrearsLoansNow(), null);
        ExplainLendingService.expensesByLabel(f.expenseKinds())
                .forEach(k -> put(k.getKey().toLowerCase(Locale.ROOT), k.getValue(), null));
        for (int i = 0; i < people.size(); i++) {
            Officer o = people.get(i);
            String who = "officer " + (char) ('a' + i) + " ";
            put(who + "cash", o.collectedMinor(), o.collectedBeforeMinor());
            put(who + "arrears", o.arrearsMinor(), null);
            put(who + "active", o.activeLoans(), null);
        }
    }

    /** What makes up a figure: the income that adds to it and what takes from it. */
    private static final Map<String, List<String>> ADDS = Map.of(
            "net", List.of("interest", "fees", "penalties", "recovered"),
            "gross", List.of("interest", "fees", "penalties"));

    private static final List<String> TAKES = List.of("expenses", "writtenoff");

    /** The parts that moved a figure the way it went, the main one first; none when it did not move. */
    private List<String> reasons(String of) {
        long change = facts.get(of).change();
        Map<String, Long> pushes = new HashMap<>();
        ADDS.get(of).forEach(k -> pushes.put(k, facts.get(k).change()));
        if (of.equals("net")) {
            TAKES.forEach(k -> pushes.put(k, -facts.get(k).change()));
        }
        return pushes.entrySet().stream()
                .filter(e -> change != 0 && e.getValue() != 0 && e.getValue() > 0 == change > 0)
                .sorted(Comparator.<Map.Entry<String, Long>>comparingLong(e -> -Math.abs(e.getValue()))
                        .thenComparing(Map.Entry::getKey))
                .map(Map.Entry::getKey)
                .toList();
    }

    /** The one officer with the highest value above zero, or null: none, a tie, or nobody to compare with. */
    private String mostOf(ToLongFunction<Officer> value) {
        List<Long> all = people.stream().map(value::applyAsLong).toList();
        long top = all.stream().mapToLong(v -> v).max().orElse(0);
        return people.size() < 2
                        || top <= 0
                        || all.stream().filter(v -> v == top).count() != 1
                ? null
                : "officer " + (char) ('a' + all.indexOf(top));
    }

    private String mostArrears() {
        return mostOf(Officer::arrearsMinor);
    }

    private String collectedMost(boolean up) {
        return mostOf(o ->
                up ? o.collectedMinor() - o.collectedBeforeMinor() : o.collectedBeforeMinor() - o.collectedMinor());
    }

    /** The figures an owner should look at: what went the wrong way, and the officers it shows most with. */
    private List<String> worthALook() {
        List<String> out = new ArrayList<>();
        for (String key : List.of("arrears", "expenses", "writtenoff")) {
            Fact f = facts.get(key);
            if (f.before() != null && f.change() > 0) {
                out.add(key);
            }
        }
        if (mostArrears() != null) {
            out.add(mostArrears() + " arrears");
        }
        if (collectedMost(false) != null) {
            out.add(collectedMost(false) + " cash");
        }
        return out;
    }

    private static final Map<String, String> WORDS = Map.of(
            "interest", "interest collected",
            "fees", "fees collected",
            "penalties", "penalties collected",
            "recovered", "recoveries on loans written off earlier",
            "writtenoff", "loans written off");

    /** What our code worked out from the figures, for the model to choose from: reasons and what is worth a look. */
    String findings() {
        StringBuilder out = new StringBuilder();
        for (String of : List.of("net", "gross")) {
            // A second reason only when it weighs something beside the first: "mainly because expenses rose and
            // penalties
            // fell" misleads when the penalties were a hundredth of it.
            List<String> all = reasons(of);
            List<String> why = all.stream()
                    .limit(2)
                    .filter(k -> Math.abs(facts.get(k).change()) * 10
                            >= Math.abs(facts.get(all.getFirst()).change()))
                    .toList();
            if (!why.isEmpty()) {
                out.append("Why: ")
                        .append(of)
                        .append(" income ")
                        .append(went(of))
                        .append(" mainly because ");
                out.append(why.stream()
                        .map(k -> WORDS.getOrDefault(k, k) + " " + went(k))
                        .collect(Collectors.joining(" and ")));
                out.append(".\n");
            }
        }
        for (String key : worthALook()) {
            out.append("Worth a look: ");
            if (key.endsWith(" arrears")) {
                out.append(named(key)).append(" holds the most arrears");
            } else if (key.endsWith(" cash")) {
                out.append(named(key)).append("'s cash collected fell the most");
            } else {
                out.append(WORDS.getOrDefault(key, key)).append(" rose");
            }
            out.append(".\n");
        }
        return out.toString();
    }

    private String went(String key) {
        return facts.get(key).change() > 0 ? "rose" : "fell";
    }

    private static String named(String officersKey) {
        return "Officer " + Character.toUpperCase(officersKey.charAt(8));
    }

    private void put(String name, Long now, Long before) {
        facts.put(name, new Fact(now, before));
    }

    /** The rule a sentence breaks, or null when everything it says is a figure's. */
    String broken(String sentence) {
        try {
            return new Reader(sentence).read();
        } catch (Refused r) {
            return r.rule;
        }
    }

    private static final class Refused extends RuntimeException {
        private final String rule;

        Refused(String rule) {
            super(rule, null, false, false);
            this.rule = rule;
        }
    }

    private static final Refused NOT_TIED = new Refused("figure_not_tied");
    private static final Refused WRONG_WAY = new Refused("direction_mismatch");
    private static final Refused UNKNOWN = new Refused("unknown_word");
    private static final Refused CAUSE = new Refused("unproved_cause");

    /** One sentence being read. */
    private final class Reader {

        private final List<Token> tokens = new ArrayList<>();
        private int at;

        /** The officer the clause is about, or null for the business. */
        private String officer;
        /** An officer was named and nothing said of them yet: a figure of somebody else must not end up beside them. */
        private boolean officerOpen;
        /** The figure the clause is about: a key of {@link #facts}, or null. */
        private String about;
        /** The figures named one after the other with no amount between: "interest, fees and penalties all lower". */
        private final List<String> listed = new ArrayList<>();
        /** The figures named since the last comma. */
        private final List<String> clause = new ArrayList<>();
        /** The figure whose direction was told and checked last, or null: only then may an amount be its change. */
        private String moved;
        /** A direction told before its figure: "a fall in gross income". */
        private Boolean fallIn;
        /** The figure and role of the amount before, for "across 25 loans" and "(12 percent)". */
        private String lastFigure;

        private Role lastRole;
        /** What the causes being told explain, or null; and whether its main one was told. */
        private String effect;

        private boolean mainTold;
        /** Every figure the sentence names, and whether it calls them worth a look. */
        private final Set<String> mentioned = new HashSet<>();

        private boolean look;

        Reader(String sentence) {
            String text =
                    sentence.toLowerCase(Locale.ROOT).replace('\u2019', '\'').replace("'s", "");
            for (String label : facts.keySet()) {
                if (label.endsWith(" expenses") || label.contains("savings") || label.contains("payment ")) {
                    text = text.replace(label, "\u00a7" + label.replace(' ', '_') + "\u00a7");
                }
            }
            for (String piece : text.split("(?=\u00a7\\p{L}[\\p{L}_]*\u00a7)|(?<=\\p{L}\u00a7)")) {
                if (piece.startsWith("\u00a7")) {
                    tokens.add(new Token("kind", piece.replace("\u00a7", "").replace('_', ' ')));
                    continue;
                }
                Matcher m = token.matcher(piece);
                while (m.find()) {
                    for (String kind : KINDS) {
                        if (m.group(kind) != null) {
                            tokens.add(new Token(kind, m.group()));
                            break;
                        }
                    }
                }
            }
        }

        private String kind(int i) {
            return i >= 0 && i < tokens.size() ? tokens.get(i).kind() : "end";
        }

        private boolean word(int i, String... any) {
            return i >= 0
                    && i < tokens.size()
                    && Set.of(any).contains(tokens.get(i).text());
        }

        String read() {
            for (at = 0; at < tokens.size(); at++) {
                Token t = tokens.get(at);
                switch (t.kind()) {
                    case "skip", "by", "to", "against", "loss" -> {
                        if (t.kind().equals("loss")) {
                            loss();
                        } else if (t.text().contains("income")
                                && !List.of("cash").contains(base(about))) {
                            throw NOT_TIED;
                        }
                    }
                    case "officer" -> {
                        closeOfficer();
                        officerOpen = true;
                        officer = t.text();
                        // "Officer B's fell": the figure of the officer before, now of this one.
                        about = about != null && OFFICERS_OWN.contains(base(about)) ? own(base(about)) : null;
                        moved = null;
                        listed.clear();
                    }
                    case "money", "count" -> amount(t);
                    case "percent" -> percent(t);
                    case "up", "down" -> direction(t.kind().equals("up"));
                    case "same" -> same();
                    case "none" -> none();
                    case "either" -> either();
                    case "earlier" -> {
                        // Only ever read together with the amount, "none" or "loss" before it.
                        if (!earlierBelongs()) {
                            throw NOT_TIED;
                        }
                    }
                    case "fresh" -> clause.forEach(f -> require(figure(f).before(), 0));
                    case "because" -> {
                        if (about != null && ADDS.containsKey(about)) {
                            effect = about;
                            mainTold = false;
                        } else if (effect == null) {
                            throw CAUSE;
                        }
                    }
                    case "most" -> most();
                    case "look" -> look = true;
                    case "so" -> so();
                    case "kind" -> name(t.text());
                    case "stop" -> {
                        closeOfficer();
                        clause.clear();
                        if (t.text().equals(";") || t.text().equals(".")) {
                            effect = null;
                        }
                        if (t.text().equals(".")) {
                            end();
                        }
                    }
                    case "word" -> {
                        if (!NEUTRAL.contains(t.text())) {
                            throw UNKNOWN;
                        }
                        if (word(at, "while", "whereas", "but", "although", "though")) {
                            effect = null;
                            clause.clear();
                        }
                    }
                    case "other" -> throw UNKNOWN;
                    default -> name(t.kind().substring(1));
                }
            }
            end();
            return null;
        }

        /** The end of a sentence: nothing of it carries over to the next. */
        private void end() {
            closeOfficer();
            if (look && (mentioned.isEmpty() || !worthALook().containsAll(mentioned))) {
                throw NOT_TIED;
            }
            look = false;
            mentioned.clear();
            listed.clear();
            zeroes.clear();
            officer = null;
            about = null;
            moved = null;
            lastFigure = null;
            lastRole = null;
        }

        /** "Officer B holds the most arrears", "Officer C's cash collected fell the most". */
        private void most() {
            boolean way = Set.of("up", "down").contains(kind(at - 1));
            officerOpen = false;
            if (kind(at + 1).equals("narrears") && officer != null && officer.equals(mostArrears())) {
                at++;
                about = own("arrears");
                moved = null;
                listed.clear();
                mentioned.add(about);
            } else if (!way
                    || officer == null
                    || !own("cash").equals(moved)
                    || !officer.equals(collectedMost(kind(at - 1).equals("up")))) {
                throw NOT_TIED;
            }
        }

        private void closeOfficer() {
            if (officerOpen) {
                throw NOT_TIED;
            }
        }

        private String base(String key) {
            return key == null ? "" : key.startsWith("officer ") ? key.substring(10) : key;
        }

        private String own(String base) {
            return officer + " " + base;
        }

        private Fact figure(String key) {
            Fact f = facts.get(key);
            if (f == null) {
                throw NOT_TIED;
            }
            return f;
        }

        private void require(Long value, long told) {
            if (value == null || value != told) {
                throw NOT_TIED;
            }
        }

        /** A figure's name: what the next amounts and directions are about. */
        private void name(String name) {
            String key = name;
            boolean straightAfterOfficer = kind(at - 1).equals("officer")
                    || word(at - 1, "in") && kind(at - 2).equals("officer");
            if (name.equals("collected")) {
                if (officer == null) {
                    // "UGX 40,000 of penalties were collected": the verb of a figure already named.
                    if (about == null
                            || !Set.of("interest", "fees", "penalties", "cash").contains(about)) {
                        throw NOT_TIED;
                    }
                    return;
                }
                key = own("cash");
            } else if (name.equals("active")) {
                throw NOT_TIED; // read with its number, never alone
            } else if (OFFICERS_OWN.contains(name) && officer != null && straightAfterOfficer) {
                key = own(name);
            } else {
                officer = null;
                key = name.equals("arrears") ? arrears(at) : name;
            }
            boolean list = !listed.isEmpty() && (kind(at - 1).equals("stop") || word(at - 1, "and", "or"));
            if (!list) {
                listed.clear();
            }
            about = key;
            moved = null;
            lastFigure = null;
            figure(key);
            mentioned.add(key);
            listed.add(key);
            clause.add(key);
            if (fallIn != null) {
                way(key, fallIn);
                fallIn = null;
            }
        }

        /** The arrears meant at this place: today's when "now" stands beside the word and the two differ. */
        private String arrears(int i) {
            boolean now = word(i + 1, "now") || word(i + 2, "now") || word(i - 1, "now") || word(i - 2, "now");
            return now && facts.containsKey("arrears now") ? "arrears now" : "arrears";
        }

        private void direction(boolean up) {
            if (word(at + 1, "in")) {
                fallIn = up;
                return;
            }
            if (about == null) {
                throw NOT_TIED;
            }
            for (String key : listed.isEmpty() ? List.of(about) : List.copyOf(listed)) {
                way(key, up);
            }
            listed.clear();
        }

        private void way(String key, boolean up) {
            Fact f = figure(key);
            if (f.before() == null || f.change() == 0 || f.change() > 0 != up) {
                throw WRONG_WAY;
            }
            if (effect != null) {
                pushes(key, effect);
            }
            moved = key;
            if (key.startsWith("officer ")) {
                officerOpen = false;
            }
        }

        /** Refuses a reason our code did not find, and one told before the main one. */
        private void pushes(String cause, String of) {
            List<String> why = ADDS.containsKey(of) ? reasons(of) : List.of();
            if (!why.contains(cause) || !mainTold && !why.getFirst().equals(cause)) {
                throw CAUSE;
            }
            mainTold = true;
        }

        /** "Expenses rose by X, so net income fell": what stands before is the cause. */
        private void so() {
            String cause = about;
            int next = at + 1;
            while (kind(next).equals("word")) {
                next++;
            }
            String of = kind(next).startsWith("n") ? kind(next).substring(1) : "";
            if (cause == null
                    || figure(cause).before() == null
                    || !Set.of("net", "gross").contains(of)) {
                throw CAUSE;
            }
            mainTold = false;
            pushes(cause, of);
        }

        private void same() {
            String key = lastFigure != null && figure(lastFigure).before() != null ? lastFigure : about;
            if (key == null || figure(key).before() == null || figure(key).change() != 0) {
                throw WRONG_WAY;
            }
        }

        /** "a loss in the period before", with no amount. */
        private void loss() {
            Fact f = figure(about == null ? "" : about);
            Long value = kind(at - 1).equals("against") ? f.before() : f.now();
            if (value == null || value >= 0) {
                throw WRONG_WAY;
            }
        }

        /** "no penalties", "nothing was written off", "none before". */
        private void none() {
            int next = at + 1;
            while (kind(next).equals("word")
                    && NEUTRAL.contains(tokens.get(next).text())) {
                next++;
            }
            if (kind(next).equals("earlier")) {
                require(figure(about == null ? "" : about).before(), 0);
                lastFigure = about;
                lastRole = Role.BEFORE;
                return;
            }
            if (!kind(next).startsWith("n") || kind(next).equals("none")) {
                throw NOT_TIED;
            }
            at = next;
            name(kind(next).substring(1));
            require(figure(about).now(), 0);
            zeroes.clear();
            zeroes.add(about);
            while (word(at + 1, "or") && kind(at + 2).startsWith("n")) {
                at += 2;
                name(kind(at).substring(1));
                require(figure(about).now(), 0);
                zeroes.add(about);
            }
            if (effect != null) {
                for (String z : zeroes) {
                    pushes(z, effect);
                }
            }
        }

        private final List<String> zeroes = new ArrayList<>();

        private void either() {
            if (!zeroes.isEmpty()) {
                zeroes.forEach(z -> require(figure(z).before(), 0));
            } else if (lastFigure == null
                    || figure(lastFigure).before() == null
                    || figure(lastFigure).change() != 0) {
                throw NOT_TIED;
            }
        }

        private boolean earlierBelongs() {
            // "UGX X before", "down UGX X on the period before", "lower than in the period before", "a loss before"
            return lastRole == Role.BEFORE
                    || lastRole == Role.CHANGE
                    || moved != null
                    || kind(at - 1).equals("loss")
                    || kind(at - 1).equals("same");
        }

        private long minor(String text) {
            String digits = text.replaceAll("[^\\d.]", "");
            long v = new BigDecimal(digits).movePointRight(decimals).longValueExact();
            if (v == 0 && !text.startsWith(currency)) {
                throw NOT_TIED; // "a loss of UGX 0"
            }
            return text.startsWith("-") || text.startsWith("minus") || text.contains("loss") ? -v : v;
        }

        /** An amount or a number of loans: finds its figure, its period and whether it is a change, and compares. */
        private void amount(Token t) {
            boolean money = t.kind().equals("money");
            long told = money ? minor(t.text()) : Long.parseLong(t.text().replace(",", ""));
            Role role = role();
            int next = at + 1;
            String key = money ? about : loansOf(next);
            if (money && "loans".equals(about)) {
                // "14 loans were lent out, worth UGX X"
                key = "lent";
                about = key;
                moved = null;
            }
            // The name may follow: "UGX 100,000 was written off", "UGX 36,000 in arrears", "14 loans were lent out".
            int after = next;
            while (kind(after).equals("word")
                    && word(after, "is", "are", "was", "were", "in", "of", "still", "loans", "loan", "now")) {
                after++;
            }
            if (money
                    && Set.of("nwrittenoff", "nrecovered", "narrears", "nlent").contains(kind(after))
                    && !kind(next).equals("stop")) {
                String named = kind(after).substring(1);
                boolean owns = named.equals("arrears") && officer != null;
                if (!owns) {
                    officer = null;
                }
                key = owns ? own("arrears") : named.equals("arrears") ? arrears(after) : named;
                if (!key.equals(about)) {
                    listed.clear();
                    moved = null;
                    role = role == Role.CHANGE ? Role.NOW : role;
                }
                about = key;
                clause.add(key);
                mentioned.add(key);
                at = after;
                if (effect != null) {
                    pushes(key, effect);
                }
            }
            boolean earlier =
                    kind(word(at + 1, "loans", "loan") ? at + 2 : at + 1).equals("earlier");
            if (earlier && towards()) {
                throw NOT_TIED; // "to UGX X before"
            }
            // "UGX X before" is the earlier figure; "down UGX X on the period before" is still the change.
            if (role != Role.CHANGE && earlier) {
                role = Role.BEFORE;
            }
            if (key == null) {
                throw NOT_TIED;
            }
            // "of the total expenses": a figure told as a part of another, which nothing here can check.
            int part = at + (word(at + 1, "loans", "loan") ? 2 : 1);
            boolean partOf = word(part, "of", "in", "on");
            while (kind(part).equals("word")) {
                part++;
            }
            if (partOf
                    && (kind(part).startsWith("n") && !kind(part).equals("none")
                            || kind(part).equals("officer")
                            || kind(part).equals("kind"))) {
                throw NOT_TIED;
            }
            if (key.startsWith("officer ")) {
                officerOpen = false;
            }
            Fact f = figure(key);
            switch (role) {
                case NOW -> require(f.now(), told);
                case BEFORE -> require(f.before(), told);
                case CHANGE -> {
                    if (!key.equals(moved) || told < 0) {
                        throw NOT_TIED;
                    }
                    require(Math.abs(f.change()), told);
                }
            }
            lastFigure = key;
            lastRole = role;
            listed.clear();
            if (!money && !key.equals("inarrears") && !base(key).equals("active")) {
                about = key;
                moved = null;
                listed.clear();
            }
        }

        /** Which count a number is: the loans lent out, those in arrears, or an officer's active loans. */
        private String loansOf(int next) {
            if (kind(next).equals("nactive")) {
                if (officer == null) {
                    throw NOT_TIED;
                }
                at = next;
                return own("active");
            }
            if (kind(next).equals("nloans") || "loans".equals(about) || "lent".equals(about)) {
                if (kind(next).equals("nloans")) {
                    at = next;
                }
                officer = null;
                return "loans";
            }
            // The number of loans in arrears is today's.
            String today = facts.containsKey("arrears now") ? "arrears now" : "arrears";
            if (kind(next).equals("narrears") && tokens.get(next).text().startsWith("loan") && officer == null) {
                at = next;
                return "inarrears";
            }
            return today.equals(about) && word(next, "loans", "loan") ? "inarrears" : null;
        }

        /** Whether "to" leads up to the amount. */
        private boolean towards() {
            int i = at - 1;
            while (kind(i).equals("word") || kind(i).equals("money") || kind(i).equals("count")) {
                i--;
            }
            return kind(i).equals("to");
        }

        /** What the words before an amount make of it. */
        private Role role() {
            int i = at - 1;
            while (kind(i).equals("word") || kind(i).equals("stop") && word(i, "(")) {
                i--;
            }
            return switch (kind(i)) {
                case "by" -> Role.CHANGE;
                case "against" -> Role.BEFORE;
                case "up", "down" -> Role.CHANGE;
                default -> {
                    // "a fall in gross income of X"
                    if (about != null
                            && about.equals(moved)
                            && kind(i).startsWith("n")
                            && word(at - 1, "of")
                            && word(i - 1, "in")) {
                        yield Role.CHANGE;
                    }
                    yield Role.NOW;
                }
            };
        }

        /** The share a change is of the figure before, told straight after the change or the direction. */
        private void percent(Token t) {
            long told = Long.parseLong(t.text().replaceAll("\\D", ""));
            String key = moved != null ? moved : lastFigure;
            Fact f = figure(key == null ? "" : key);
            if (!key.equals(moved) || f.before() == null || f.before() <= 0) {
                throw NOT_TIED;
            }
            require(Math.round(Math.abs(f.change()) * 100.0 / f.before()), told);
        }
    }
}
