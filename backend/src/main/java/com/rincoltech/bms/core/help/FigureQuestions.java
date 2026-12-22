package com.rincoltech.bms.core.help;

import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.TextStyle;
import java.time.temporal.TemporalAdjusters;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A plain question about the business's own figures, mapped to one of a fixed set of read-only report queries (issue #1148,
 * ADR-176): "how much did the Zorvex shop make this week?" becomes {@code sales}, place {@code S2}, period {@code this_week}.
 * The model only chooses; it never sees a figure and never writes the answer. The vertical runs the chosen query under the
 * asker's own permissions and branches and renders the sentence and the link itself, so a number in an answer always comes
 * from a report.
 *
 * <p>The chain, keys, never-Claude guard and spend log are Ask BMS's (ADR-096): Gemini, then Groq, then DeepSeek, every call
 * reserved in {@code help_ask_spend} before it is made, and every call also held against the AI assistant's daily caps in
 * {@code ai_calls} as the other AI features are. An answer that is not a valid choice counts as a failed provider and the
 * next is tried. The tool list is the system message, fixed per vertical, so a provider that caches a repeated prefix serves
 * it from its cache; the place codes and the question follow. Before the question leaves, every place name the vertical
 * hands over becomes its code ({@code S1}, {@code B1}); then every word left must be a report word of a fixed list (or a
 * short number or a year), or nothing is sent at all, so a person's, an item's or a supplier's name never leaves, in any case.
 * Nothing is sent unless the business's AI assistant is on, acknowledged and under its daily caps (ADR-037), and every
 * question takes the asker's Ask BMS hourly ticket first. Not to be called inside a transaction: a provider may take its
 * whole budget.
 */
public interface FigureQuestions {

    /** The most characters a question may have, as an Ask BMS question. */
    int MAX_QUESTION = 300;

    /** The most characters of a word that stopped a question that are shown back. */
    int MAX_WORD = 40;

    /**
     * One report query the model may choose.
     *
     * @param name lower case with underscores, for example {@code sales}
     * @param says what it answers, in a few plain words, for the model
     * @param takesPeriod whether a period goes with it; a query that reads "now" (stock, who owes) takes none
     */
    record Tool(String name, String says, boolean takesPeriod) {}

    /**
     * @param kind what the question is about, for the log, for example {@code retail_ask}
     * @param about one line saying whose figures these are, for the model, for example "a shop owner's shops"
     * @param tools the queries the vertical runs, in a fixed order so the system message is the same on every call
     * @param places code to name of every place the asker may name ({@code S1} to "Zorvex Test Shop"); the names never leave
     * @param question the question as typed
     */
    record Request(String kind, String about, List<Tool> tools, Map<String, String> places, String question) {

        public Request {
            tools = List.copyOf(tools);
            places = Map.copyOf(places);
        }

        @Override
        public String toString() {
            return "Request[kind=" + kind + ", tools=" + tools.size() + ", chars="
                    + (question == null ? 0 : question.length()) + "]";
        }
    }

    /**
     * The model's choice, checked: a tool of the request, a place code of the request or null for every place, and a period
     * (the tool's default when it takes one and the question named none, null when it takes none).
     *
     * @param provider the provider that chose
     */
    record Choice(String tool, String place, Period period, String provider) {}

    /**
     * The choice, or why there is none: {@code ai_off}, {@code not_acknowledged}, {@code daily_cap} (the AI assistant may not
     * be used, or its caps refused the call), {@code not_sent} (a word of the question is not a report word or a place
     * name, so it may be a person's or an item's name, and nothing was sent), {@code rate_limited} (the asker's hourly
     * questions are used up), {@code no_provider}, {@code all_failed} (every provider failed or answered nothing usable),
     * {@code unknown} (no tool answers the question).
     *
     * @param stoppedBy for {@code not_sent}, the word that stopped the question, to show to the asker alone: it may be a
     *     person's name, so it is never logged or stored; null otherwise
     */
    record Result(Choice choice, String reason, String stoppedBy) {

        public Result(Choice choice, String reason) {
            this(choice, reason, null);
        }

        public static Result none(String reason) {
            return new Result(null, reason);
        }

        public static Result notSent(String stoppedBy) {
            return new Result(null, "not_sent", stoppedBy);
        }

        @Override
        public String toString() {
            return "Result[choice=" + choice + ", reason=" + reason + "]";
        }
    }

    // JUSTIFICATION-A3: a new public port of issue #1148; the answer types belong with it so both verticals share one
    // shape.

    /** The body a vertical's route takes. */
    @Schema(name = "FigureQuestion")
    record Asked(
            @NotBlank @Size(min = 3, max = MAX_QUESTION) String question) {

        @Override
        public String toString() {
            return "Asked[chars=" + (question == null ? 0 : question.length()) + "]";
        }
    }

    /** A screen of the app, to open: {@code to} is its path, {@code label} its name. */
    @Schema(name = "FigureLink")
    record Link(String to, String label) {}

    /**
     * What the asker sees. Every sentence is the application's own: a figure from the report the link opens, or a fixed line.
     *
     * @param source {@code figure} (the answer holds a figure), {@code not_allowed} (the report exists but the asker may not
     *     see it) or {@code unanswered} (no figure: the reason says why and the link is the closest report)
     */
    @Schema(name = "FigureAnswer")
    record Answer(
            @Schema(
                    description = "figure: the answer holds a figure; not_allowed: the asker may not see it;"
                            + " unanswered: no figure, see reason")
            String source,

            @Schema(
                    description = "For unanswered only: unknown, not_sent, period_too_long, ai_off, not_acknowledged,"
                            + " daily_cap, rate_limited, no_provider or all_failed; null otherwise")
            String reason,

            @Schema(description = "One or two sentences, written by the application, never by the model")
            String answer,

            Link link) {

        public static Answer figure(String answer, Link link) {
            return new Answer("figure", null, answer, link);
        }

        public static Answer notAllowed(String answer, Link link) {
            return new Answer("not_allowed", null, answer, link);
        }

        public static Answer unanswered(String reason, Link closest) {
            return new Answer("unanswered", reason, message(reason), closest);
        }

        /** The line for a result with no choice: for {@code not_sent} it shows the asker which word to change. */
        public static Answer unanswered(Result result, Link closest) {
            return new Answer("unanswered", result.reason(), message(result), closest);
        }

        private static String message(Result result) {
            String word = result.stoppedBy();
            if (!"not_sent".equals(result.reason()) || word == null) {
                return message(result.reason());
            }
            if (word.chars().anyMatch(Character::isDigit)) {
                return "Your question was not sent. It has numbers in figures that are long, alone or together, or that"
                        + " start with 0, so they could be a phone, ID or account number. Write an amount in words, such as"
                        + " five hundred thousand, or take the numbers out, then ask again.";
            }
            if (word.indexOf(' ') >= 0) {
                return "Your question was not sent. It has a number that could be a phone, ID or account number. Take the"
                        + " number out, then ask again.";
            }
            String shown = word.length() > MAX_WORD ? word.substring(0, MAX_WORD) + "..." : word;
            return "Your question was not sent. The assistant cannot tell what \"" + shown
                    + "\" means here, and it may be a name."
                    + " Take it out or use an everyday word, then ask again. To see what one person owes, open that"
                    + " person's page in the app.";
        }

        /** The fixed line of each reason there is no figure. */
        public static String message(String reason) {
            return switch (reason) {
                case "unknown" ->
                    "I can only answer questions about sales, profit, money and stock figures yet."
                            + " This report may have it.";
                case "ai_off" -> "Questions about your figures need the AI assistant switched on in Settings.";
                case "not_acknowledged" ->
                    "An administrator has to read what the AI assistant sends before it can"
                            + " answer questions about your figures.";
                case "not_sent" ->
                    "Your question was not sent. Type it again in plain words, with the shop or branch name if you"
                            + " want one place.";
                case "period_too_long" ->
                    "I can add up expenses for about three months at a time. Ask for a shorter period, or open"
                            + " the report below.";
                case "daily_cap" -> "Today's AI questions are used up. The report below has the figure.";
                case "rate_limited" ->
                    "You have asked many questions in the last hour. Try again later, or open the" + " report below.";
                default -> "Could not answer now. The report below has the figure.";
            };
        }
    }

    /**
     * Why a question about figures may not be asked for the bound business now, or null when it may: {@code ai_off},
     * {@code not_acknowledged}, {@code daily_cap} or {@code no_provider}. Reads the AI assistant's settings in its own
     * transaction.
     */
    String refusal();

    /**
     * Maps the question to a tool. {@code today} is the business date in the business's time zone, for the period.
     *
     * @param defaultPeriod the period a tool that takes one gets when the question names none, for example {@code today}
     */
    Result choose(Request request, LocalDate today, String defaultPeriod);

    /**
     * A period the model may name, resolved on the server against the business date, so no date is ever sent: {@code today},
     * {@code yesterday}, {@code this_week} and {@code last_week} (weeks start on Monday), {@code this_month}, {@code
     * last_month}, {@code last_7_days}, {@code last_30_days}, {@code this_year}, or {@code month_1} to {@code month_12} (the
     * latest such month that has started).
     *
     * @param words how an answer says it: "today", "this week", "November 2026"
     */
    record Period(String code, LocalDate from, LocalDate to, String words) {

        private static final Pattern MONTH = Pattern.compile("month_(1[0-2]|[1-9])");

        /** Every code but the twelve months, for the model's instructions. */
        public static final List<String> CODES = List.of(
                "today",
                "yesterday",
                "this_week",
                "last_week",
                "this_month",
                "last_month",
                "last_7_days",
                "last_30_days",
                "this_year");

        public static Optional<Period> resolve(String code, LocalDate today) {
            if (code == null || today == null) {
                return Optional.empty();
            }
            LocalDate monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
            YearMonth month = YearMonth.from(today);
            Period period = switch (code) {
                case "today" -> new Period(code, today, today, "today");
                case "yesterday" -> new Period(code, today.minusDays(1), today.minusDays(1), "yesterday");
                case "this_week" -> new Period(code, monday, today, "this week");
                case "last_week" -> new Period(code, monday.minusWeeks(1), monday.minusDays(1), "last week");
                case "this_month" -> new Period(code, month.atDay(1), today, "this month");
                case "last_month" -> {
                    YearMonth last = month.minusMonths(1);
                    yield new Period(code, last.atDay(1), last.atEndOfMonth(), "in " + monthWords(last));
                }
                case "last_7_days" -> new Period(code, today.minusDays(6), today, "in the last 7 days");
                case "last_30_days" -> new Period(code, today.minusDays(29), today, "in the last 30 days");
                case "this_year" -> new Period(code, today.withDayOfYear(1), today, "this year");
                default -> null;
            };
            if (period != null) {
                return Optional.of(period);
            }
            Matcher m = MONTH.matcher(code);
            if (!m.matches()) {
                return Optional.empty();
            }
            YearMonth asked = YearMonth.of(today.getYear(), Integer.parseInt(m.group(1)));
            if (asked.isAfter(month)) {
                asked = asked.minusYears(1);
            }
            LocalDate to = asked.equals(month) ? today : asked.atEndOfMonth();
            return Optional.of(new Period(code, asked.atDay(1), to, "in " + monthWords(asked)));
        }

        private static String monthWords(YearMonth month) {
            return month.getMonth().getDisplayName(TextStyle.FULL, Locale.ENGLISH) + " " + month.getYear();
        }
    }
}
