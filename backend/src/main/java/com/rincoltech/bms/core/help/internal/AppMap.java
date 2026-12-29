package com.rincoltech.bms.core.help.internal;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * The app map (issue #1242, ADR-189): every staff screen feature search can open, with its name, its hint and the words that
 * find it, and every help tip with its screen, as {@code frontend/src/words/app-map.json} says (made from the PWA's own
 * feature search by {@code app-map.test.ts}, copied onto the classpath under {@code words} like the unit words). Ask BMS
 * answers from it when no article matches. Each screen carries what opens it (every permission, module and capability of a
 * smallest session that lists it), so a person is never pointed at a screen they cannot open. Read once at start.
 */
@Component
class AppMap {

    private static final Logger log = LoggerFactory.getLogger(AppMap.class);
    static final String LOCATION = "words/app-map.json";
    private static final Pattern WORD = Pattern.compile("\\p{L}[\\p{L}'\\-]*|\\[[a-z]+\\]");

    /** Between two permissions of one {@code needs_any} entry that only together open a screen, as {@code app-map.ts} writes it. */
    private static final String TOGETHER = " \\+ ";

    /** Words of a question that say nothing about a screen. */
    static final Set<String> STOP = Set.of(
            "how", "what", "why", "where", "when", "who", "which", "can", "could", "should", "would", "will", "is",
            "are", "was", "do", "does", "did", "i", "we", "my", "our", "me", "you", "your", "please", "hello", "hi",
            "help", "bms", "ask", "there", "it", "this", "that", "the", "a", "an", "if", "then", "need", "want", "tell",
            "show", "to", "of", "in", "on", "for", "and", "or", "with", "from", "at", "by", "app", "use", "using",
            "get", "make", "see", "find", "go", "about", "be", "have", "has", "all", "any", "some", "into", "up", "out",
            "screen", "page");

    /** One screen and what opens it. */
    record Screen(
            String path,
            String label,
            String hint,
            List<String> words,
            List<String> needs,
            List<String> needsAny,
            List<String> modules,
            List<String> capabilities) {

        /**
         * Every permission, module and capability it needs, and one entry at least of {@code needsAny} when it names some, an
         * entry {@code a + b} being both permissions together (issue #1666); capabilities as {@code module:capability}.
         */
        boolean openTo(
                Set<String> permissions, Set<String> enabledModules, Map<String, List<String>> enabledCapabilities) {
            if (!permissions.containsAll(needs) || !enabledModules.containsAll(modules)) {
                return false;
            }
            if (!needsAny.isEmpty()
                    && needsAny.stream().noneMatch(any -> permissions.containsAll(List.of(any.split(TOGETHER))))) {
                return false;
            }
            for (String c : capabilities) {
                int at = c.indexOf(':');
                List<String> on = enabledCapabilities.getOrDefault(c.substring(0, Math.max(0, at)), List.of());
                if (at < 0 || !on.contains(c.substring(at + 1))) {
                    return false;
                }
            }
            return true;
        }
    }

    /** One help tip, on its screen. */
    record Tip(String key, String label, String text, String path) {}

    /** A screen that matches a question, with the tip that matched it when one did, and how well. */
    record Match(Screen screen, Tip tip, int score) {}

    private final List<Screen> screens;
    private final List<Tip> tips;
    private final Set<String> vocabulary;

    @Autowired
    AppMap(ObjectMapper mapper) {
        this(read(mapper));
    }

    AppMap(JsonNode root) {
        List<Screen> s = new ArrayList<>();
        for (JsonNode n : root.path("screens")) {
            s.add(new Screen(
                    n.path("path").asString(""),
                    n.path("label").asString(""),
                    n.path("hint").asString(""),
                    strings(n.path("words")),
                    strings(n.path("needs")),
                    strings(n.path("needs_any")),
                    strings(n.path("modules")),
                    strings(n.path("capabilities"))));
        }
        List<Tip> t = new ArrayList<>();
        for (JsonNode n : root.path("tips")) {
            t.add(new Tip(
                    n.path("key").asString(""),
                    n.path("label").asString(""),
                    n.path("text").asString(""),
                    n.path("path").asString("")));
        }
        this.screens = List.copyOf(s);
        this.tips = List.copyOf(t);
        Set<String> words = new HashSet<>();
        for (Screen screen : screens) {
            words.addAll(wordsOf(screen.label() + " " + screen.hint() + " " + String.join(" ", screen.words())));
        }
        for (Tip tip : tips) {
            words.addAll(wordsOf(tip.label() + " " + tip.text()));
        }
        this.vocabulary = Set.copyOf(words);
        if (screens.isEmpty()) {
            log.error("no app map on the classpath under {}: Ask BMS cannot suggest a screen", LOCATION);
        }
    }

    private static JsonNode read(ObjectMapper mapper) {
        ClassPathResource resource = new ClassPathResource(LOCATION);
        if (!resource.exists()) {
            return mapper.createObjectNode();
        }
        try (InputStream in = resource.getInputStream()) {
            return mapper.readTree(in);
        } catch (IOException e) {
            throw new UncheckedIOException("the app map could not be read", e);
        }
    }

    private static List<String> strings(JsonNode array) {
        List<String> out = new ArrayList<>();
        for (JsonNode n : array) {
            out.add(n.asString(""));
        }
        return List.copyOf(out);
    }

    List<Screen> screens() {
        return screens;
    }

    /** The words of a text, lower case, placeholders such as {@code [name]} kept whole. */
    static List<String> wordsOf(String text) {
        List<String> out = new ArrayList<>();
        Matcher m = WORD.matcher(text.toLowerCase(Locale.ROOT));
        while (m.find()) {
            out.add(m.group());
        }
        return out;
    }

    /** Every word of the map's screens and tips, for the help gap's kept words. */
    Set<String> vocabulary() {
        return vocabulary;
    }

    /**
     * The screens the person may open that the question names, best first, at most {@code limit}: each question word that is
     * not a stop word and starts a word of the screen's name counts 3, of its search words 2, of its hint or of a tip on it 1,
     * one less (at least 1) when only a word of the screen starts it instead ("cashier" on "Cash"); a screen needs one such
     * word at least. {@code prefer}, the screen the question was asked from (the ? of its header),
     * comes first when the person may open it.
     */
    List<Match> search(
            String question,
            String prefer,
            Set<String> permissions,
            Set<String> enabledModules,
            Map<String, List<String>> enabledCapabilities,
            int limit) {
        Set<String> asked = new LinkedHashSet<>();
        for (String w : wordsOf(question)) {
            if (!STOP.contains(w) && !w.startsWith("[") && w.length() > 1) {
                asked.add(w);
            }
        }
        List<Match> found = new ArrayList<>();
        for (Screen s : screens) {
            if (!s.openTo(permissions, enabledModules, enabledCapabilities)) {
                continue;
            }
            int score = 0;
            List<String> label = wordsOf(s.label());
            List<String> synonyms = wordsOf(String.join(" ", s.words()));
            List<String> hint = wordsOf(s.hint());
            Tip best = null;
            for (String w : asked) {
                int named = Math.max(weight(label, w, 3), Math.max(weight(synonyms, w, 2), weight(hint, w, 1)));
                if (named > 0) {
                    score += named;
                } else {
                    for (Tip t : tips) {
                        if (t.path().equals(s.path()) && starts(wordsOf(t.label() + " " + t.text()), w)) {
                            score += 1;
                            best = best == null ? t : best;
                            break;
                        }
                    }
                }
            }
            boolean preferred = s.path().equals(prefer);
            if (score > 0 || preferred) {
                found.add(new Match(s, best, preferred ? score + 100 : score));
            }
        }
        return found.stream()
                .sorted(Comparator.comparingInt(Match::score).reversed())
                .limit(limit)
                .toList();
    }

    /**
     * {@code full} when a word starts with the typed one; one less, at least 1, when only the typed word starts with a word
     * ("cashier" on "Cash"), so "invite a cashier" finds Invite someone before Cash summary; 0 when neither.
     */
    private static int weight(List<String> words, String typed, int full) {
        for (String w : words) {
            if (w.startsWith(typed)) {
                return full;
            }
        }
        return starts(words, typed) ? Math.max(1, full - 1) : 0;
    }

    private static boolean starts(List<String> words, String typed) {
        for (String w : words) {
            if (w.startsWith(typed) || (typed.length() > 3 && typed.startsWith(w) && w.length() > 3)) {
                return true;
            }
        }
        return false;
    }
}
