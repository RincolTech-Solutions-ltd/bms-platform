package com.rincoltech.bms.core.help.internal;

import com.rincoltech.bms.core.ai.AiGateway;
import com.rincoltech.bms.core.ai.LlmClient;
import com.rincoltech.bms.core.help.HelpGaps;
import com.rincoltech.bms.core.tenancy.ModuleSettings;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Ask BMS when no help article matches (issue #1242, ADR-189): the app map's screens the asker may open that the question
 * names, phrased in one line with the screen to open by the ADR-037 gate ({@link AiGateway}, purpose {@code help_fallback},
 * the business's caps and a daily limit of calls of this purpose) while the assistant is on, else the best screens as links;
 * Ask us only when nothing matches. Every such question is kept as a help gap with the app's own words only.
 *
 * <p>Prompt caching: the instructions and the whole app map (names and hints of every screen, not what opens them) are the
 * system message, the same text for every question of every business, so a provider that caches a repeated prefix (the
 * OpenAI-compatible ones do it by themselves; the adapter sends no {@code cache_control}, ADR-186 decision 5) serves it from
 * its cache. Only the question and the screens this person may open follow, in the user message. Our code accepts the answer
 * only when its screen is one of those, and the line has no link, address or number.
 */
@Component
class AppMapFallback implements HelpGaps {

    private static final Logger log = LoggerFactory.getLogger(AppMapFallback.class);

    static final String PURPOSE = "help_fallback";

    /** The most calls of this purpose a business makes a day; past it the screens are listed with no line. */
    static final int CALLS_PER_DAY = 200;

    static final int SCREENS = 3;
    static final int MAX_LINE = 240;

    static final String INSTRUCTIONS_HEAD = """
            You help a person use the BMS app. They asked a question the help articles do not answer. You are given the \
            app's screens below, and after the question the few screens this person may open that match it. Answer in ONE \
            short plain English sentence that tells them which screen to open and what to do there, using only the names \
            and hints given; never invent a button, a step or a rule. Never repeat a name, a phone number or any personal \
            detail. Reply with one JSON object only: {"answer": "<the sentence>", "path": "<the path of one of the \
            matching screens>"}; if none fits, {"answer": "", "path": ""}.

            The app's screens (path: name, what it is for):
            """;

    private static final java.util.regex.Pattern NOT_A_LINE =
            java.util.regex.Pattern.compile("(?i)https?://|www\\.|@|\\d(?:[\\s.\\-]?\\d){5,}");

    /** Question words a gap keeps besides the app's own words. */
    private static final Set<String> KEPT = Set.of(
            "how",
            "what",
            "why",
            "where",
            "when",
            "who",
            "which",
            "can",
            "could",
            "do",
            "does",
            "did",
            "i",
            "we",
            "my",
            "is",
            "are",
            "to",
            "the",
            "a",
            "an",
            "of",
            "in",
            "on",
            "for",
            "and",
            "or",
            "with",
            "from",
            "app",
            "data",
            "use",
            "get",
            "make",
            "see",
            "find",
            "change",
            "add",
            "remove",
            "delete",
            "download",
            "print",
            "send",
            "pay");

    record Result(String text, List<AppMap.Match> matches, boolean answered) {}

    private final AppMap map;
    private final HelpArticles corpus;
    private final AiGateway gateway;
    private final ModuleSettings moduleSettings;
    private final JdbcClient jdbc;
    private final ObjectMapper mapper;
    private final TransactionTemplate writes;
    private final TransactionTemplate reads;
    private final String instructions;
    private final Set<String> vocabulary;

    AppMapFallback(
            AppMap map,
            HelpArticles corpus,
            AiGateway gateway,
            ModuleSettings moduleSettings,
            JdbcClient jdbc,
            ObjectMapper mapper,
            PlatformTransactionManager transactions) {
        this.map = map;
        this.corpus = corpus;
        this.gateway = gateway;
        this.moduleSettings = moduleSettings;
        this.jdbc = jdbc;
        this.mapper = mapper;
        this.writes = new TransactionTemplate(transactions);
        this.writes.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.reads = new TransactionTemplate(transactions);
        this.reads.setReadOnly(true);
        this.instructions = instructions(map);
        Set<String> words = new HashSet<>(map.vocabulary());
        for (HelpArticles.Article a : corpus.all()) {
            words.addAll(AppMap.wordsOf(a.title() + " " + String.join(" ", a.words()) + " " + a.text()));
        }
        words.addAll(KEPT);
        this.vocabulary = Set.copyOf(words);
    }

    /** The fixed system message: the instructions, then every screen of the map in path order. */
    static String instructions(AppMap map) {
        StringBuilder out = new StringBuilder(INSTRUCTIONS_HEAD);
        for (AppMap.Screen s : map.screens()) {
            out.append(s.path()).append(": ").append(s.label());
            if (!s.hint().isBlank()) {
                out.append(", ").append(s.hint());
            }
            out.append('\n');
        }
        return out.toString();
    }

    String instructions() {
        return instructions;
    }

    /**
     * The screens the asker may open that the scrubbed question names, phrased in one line when the assistant answers; empty
     * matches when nothing fits. {@code prefer} is the screen the question was asked from, or null.
     */
    Result answer(String scrubbed, String prefer, UUID askedBy, Set<String> permissions, Set<String> modules) {
        Map<String, List<String>> capabilities = reads.execute(s -> moduleSettings.enabledCapabilities());
        List<AppMap.Match> matches = map.search(
                scrubbed, prefer, permissions, modules, capabilities == null ? Map.of() : capabilities, SCREENS);
        if (matches.isEmpty()) {
            return new Result(null, matches, false);
        }
        StringBuilder user = new StringBuilder("Question: ").append(scrubbed).append("\n\nMatching screens:\n");
        for (AppMap.Match m : matches) {
            user.append(m.screen().path()).append(": ").append(m.screen().label());
            if (m.tip() != null) {
                user.append(" (")
                        .append(m.tip().label())
                        .append(": ")
                        .append(m.tip().text())
                        .append(')');
            }
            user.append('\n');
        }
        AiGateway.AiResult result = gateway.complete(
                PURPOSE,
                askedBy,
                new LlmClient.Request(
                        List.of(
                                new LlmClient.Message("system", instructions),
                                new LlmClient.Message("user", user.toString())),
                        160,
                        true),
                CALLS_PER_DAY);
        if (!result.answered()) {
            return new Result(null, matches, false);
        }
        Optional<AppMap.Match> chosen = parse(result.text(), matches);
        if (chosen.isEmpty()) {
            return new Result(null, matches, false);
        }
        // The chosen screen first, the others after it.
        List<AppMap.Match> ordered = new ArrayList<>();
        ordered.add(chosen.get());
        matches.stream().filter(m -> m != chosen.get()).forEach(ordered::add);
        return new Result(lineOf(result.text()), ordered, true);
    }

    private String lineOf(String text) {
        try {
            return mapper.readTree(strip(text)).path("answer").asString("").strip();
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** The model's JSON, kept only when its line is short and clean and its path is one of the matching screens. */
    Optional<AppMap.Match> parse(String text, List<AppMap.Match> matches) {
        if (text == null) {
            return Optional.empty();
        }
        try {
            JsonNode root = mapper.readTree(strip(text));
            String line = root.path("answer").asString("").strip();
            String path = root.path("path").asString("").strip();
            if (line.isEmpty()
                    || line.length() > MAX_LINE
                    || NOT_A_LINE.matcher(line).find()) {
                return Optional.empty();
            }
            return matches.stream().filter(m -> m.screen().path().equals(path)).findFirst();
        } catch (RuntimeException e) {
            return Optional.empty();
        }
    }

    private static String strip(String text) {
        String body = text.strip();
        return body.startsWith("```") ? body.replaceAll("^```[a-zA-Z]*\\s*|\\s*```$", "") : body;
    }

    /** The question as a gap keeps it: the app's own words and the scrub's placeholders, every other word {@code _}. */
    String gapWords(String scrubbed) {
        List<String> out = new ArrayList<>();
        for (String w : AppMap.wordsOf(scrubbed)) {
            out.add(w.startsWith("[") || vocabulary.contains(w) ? w : "_");
        }
        String joined = String.join(" ", out).replaceAll("_(?: _)+", "_").strip();
        if (joined.isEmpty()) {
            joined = "_";
        }
        return joined.length() > 300 ? joined.substring(0, 300).strip() : joined;
    }

    /** Keeps one help gap of the bound business; a failure only loses the row, never the answer. */
    void recordGap(Instant at, String questionHash, String locale, String scrubbed, boolean answered) {
        try {
            String words = gapWords(scrubbed);
            writes.executeWithoutResult(tx -> jdbc.sql("""
                            INSERT INTO help_gaps (id, tenant_id, asked_at, question_hash, locale, words, answered)
                            VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?, ?, ?, ?)
                            """)
                    .params(
                            UUID.randomUUID(),
                            Timestamp.from(at),
                            questionHash,
                            locale,
                            words,
                            answered ? "app_map" : "nothing")
                    .update());
        } catch (RuntimeException e) {
            log.warn("help gap not kept: {}", e.getClass().getSimpleName());
        }
    }

    @Override
    public List<Gap> top(Instant from, Instant to, int limit) {
        return reads.execute(s -> jdbc.sql("SELECT words, asked, businesses, app_map FROM help_gaps_top(?, ?, ?)")
                .params(Timestamp.from(from), Timestamp.from(to), Math.max(1, Math.min(200, limit)))
                .query((rs, n) -> new Gap(
                        rs.getString("words"), rs.getLong("asked"), rs.getLong("businesses"), rs.getLong("app_map")))
                .list());
    }
}
