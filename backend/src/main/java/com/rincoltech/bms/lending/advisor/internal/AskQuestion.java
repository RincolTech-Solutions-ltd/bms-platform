package com.rincoltech.bms.lending.advisor.internal;

import com.rincoltech.bms.kernel.TypedNumbers;
import com.rincoltech.bms.lending.insights.LoanRecords.Directory;
import com.rincoltech.bms.lending.insights.LoanRecords.Named;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Makes a typed question fit to leave (ADR-220 decision 4). What goes out holds nothing but words of our own list of everyday
 * words, codes, and short numbers or amounts:
 *
 * <ul>
 *   <li>a name of the business's own (a member, a member of staff, a branch) or a loan number becomes its code, matched here
 *       first, also when it is a little misspelt; when it fits several, the person chooses and nothing is sent; a full name that
 *       has a number in it, "Mukasa John 2", is matched before anything is done to the numbers;
 *   <li>a misspelt word of lending goes as that word, never as it was typed, and the person is told how it was read;
 *   <li>any other word becomes {@value #UNKNOWN}, since it may be somebody's name ("rita" is not "rota"); the person alone is told
 *       which, and is asked for the name as it is in BMS when the question is about it;
 *   <li>phone, ID and account numbers, however they are split, and emails are taken out; sums of money stay.
 * </ul>
 *
 * <p>The one thing this cannot see is a name that is also an everyday word and not one of the business's own: "May" goes as "may".
 */
final class AskQuestion {

    static final int MAX = 300;

    static final String UNKNOWN = "[unknown name or word]";
    static final String TAKEN_OUT = "[number taken out]";

    /** @param kind {@code M}, {@code O} or {@code B} */
    record Candidate(char kind, UUID id, String name, UUID branchId) {}

    /** A name that fits several, or one person whose name has another number in it: the person chooses. */
    record Choice(String word, List<Candidate> candidates) {}

    /**
     * @param sent the question as it may leave; null when there is a choice to make or the language is not one we read
     * @param unknown the words left out, for the person alone
     * @param read names whose number nobody has and misspelt words, and how each was read, for the person alone
     * @param number a number was taken out
     * @param foreign most of the words are none we know: most likely another language
     * @param change it begins as an order to change something, which no answer to "who do you mean" would make possible
     */
    record Cleaned(
            String sent,
            Choice choice,
            List<String> unknown,
            Map<String, String> read,
            boolean number,
            boolean foreign,
            boolean change) {

        Cleaned(
                String sent,
                Choice choice,
                List<String> unknown,
                Map<String, String> read,
                boolean number,
                boolean foreign) {
            this(sent, choice, unknown, read, number, foreign, false);
        }

        @Override
        public String toString() {
            return "Cleaned[choice=" + (choice != null) + ", unknown=" + unknown.size() + "]";
        }
    }

    private static final Set<String> EVERYDAY = words("/ask/everyday-words.txt");
    private static final Set<String> GIVEN_NAMES = words("/ask/given-names.txt");

    /** How people shorten words on a phone. */
    private static final Map<String, String> SHORT = short_("""
            hw how|wat what|wats what is|whats what is|whos who is|hows how is|wen when|wer where|wher where|y why|u you|ur your|yr year
            pple people|ppl people|plz please|pls please|biz business|abt about|nw now|coz because|bcoz because|cuz because|cos because
            hav have|gud good|mch much|mny many|wch which|tmrw tomorrow|tmr tomorrow|tomoro tomorrow|2day today|2moro tomorrow
            mth month|mnth month|wk week|yest yesterday|amt amount|bal balance|cust customer|custs customers|custmers customers
            pymt payment|pymts payments|im i am|ive i have|id i would|dont do not|doesnt does not|didnt did not|havent have not
            hasnt has not|isnt is not|arent are not|cant cannot|wont will not|gimme give me|wanna want to|gonna going to|thx thanks
            defoulters defaulters|payed paid|payd paid|mo more|hv have|r are|n and|d the|dis this|dat that|de the|da the
            vs compared with|shs shillings|ush shillings|sh shillings
            """);

    private static final Set<String> DAYS_AND_MONTHS = Set.of(
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday",
            "sunday",
            "january",
            "february",
            "march",
            "april",
            "may",
            "june",
            "july",
            "august",
            "september",
            "october",
            "november",
            "december",
            "will");

    private static final Pattern FORMAT_CHARS = Pattern.compile("[\\p{Cf}\\u00AD\\u200B-\\u200F\\u2060\\uFEFF]");
    private static final Pattern EMAIL = Pattern.compile("[\\p{L}0-9._%+\\-]+@[\\p{L}0-9.\\-]+");
    private static final Pattern LINK = Pattern.compile("(?i)\\b(?:https?://|www\\.)\\S+");
    private static final Pattern ID_NUMBER = Pattern.compile("(?i)(?<![\\p{L}0-9])C[MF][A-Z0-9]{10,14}(?![\\p{L}0-9])");
    /** Up to five marks or spaces, a name that was found among them, between the digits of one number; never across a sum that was set aside. */
    private static final String GAP = "[^\\p{L}\\d\\uE000]{0,5}";

    private static final Pattern PHONE = Pattern.compile("(?<!\\d)(?:\\+?2" + GAP + "5" + GAP + "6|0)" + GAP
            + "[2-7](?:" + GAP + "\\d){8}(?!\\d)|\\+" + GAP + "\\d(?:" + GAP + "\\d){7,14}(?!\\d)");

    /** Uganda's numbers without their first 0, split in any way: nine digits from 2 to 7 on. Sums of money are set aside first. */
    private static final Pattern NINE =
            Pattern.compile("(?<!\\d|\\d,)[2-7](?:[^\\p{L}\\d\\uE000]{0,5}\\d){8}(?![^\\p{L}\\d\\uE000]{0,5}\\d)");

    /** A number standing alone that may be a sum of money, {@code 5,000,000}, {@code 5 000 000} or {@code 5000000}, or a small one such as {@code 02}. */
    private static final Pattern SUM = Pattern.compile(
            "(?<![\\d,.+]|\\d[^\\p{L}\\d]{1,5}|\\+[^\\p{L}\\d]{1,5})(\\d{1,3}(?:,\\d{3})+|\\d{1,3}(?: \\d{3})+|\\d{4,12}|0\\d)"
                    + "(?![\\d]|,\\d|[^\\p{L}\\d]{1,5}\\d)");

    private static final Pattern TOKEN = Pattern.compile(
            "[\\uE100-\\uF8FF]|[\\p{L}\\p{M}][\\p{L}\\p{M}']*|\\d+(?:,\\d{3})*(?:\\.\\d+)?[a-zA-Z]*|\\[number taken out\\]|[?.!,%:;]");
    private static final Pattern AMOUNT = Pattern.compile("\\d+(?:,\\d{3})*(?:\\.\\d+)?(?:k|K|m|M|bn|st|nd|rd|th)?");

    private AskQuestion() {}

    private static Set<String> words(String resource) {
        try (InputStream in = AskQuestion.class.getResourceAsStream(resource)) {
            return Arrays.stream(new String(in.readAllBytes(), StandardCharsets.UTF_8).split("\\s+"))
                    .filter(w -> !w.isEmpty())
                    .collect(Collectors.toUnmodifiableSet());
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static Map<String, String> short_(String text) {
        Map<String, String> out = new HashMap<>();
        for (String pair : text.strip().split("[|\\n]")) {
            String[] p = pair.strip().split(" ", 2);
            out.put(p[0], p[1]);
        }
        return Map.copyOf(out);
    }

    /** NFKC, invisible characters removed, every decimal digit as its ASCII digit, one kind of apostrophe. */
    static String normalise(String raw) {
        String s = FORMAT_CHARS
                .matcher(Normalizer.normalize(raw, Normalizer.Form.NFKC))
                .replaceAll("");
        StringBuilder out = new StringBuilder(s.length());
        s.codePoints().forEach(cp -> {
            if (Character.getType(cp) == Character.DECIMAL_DIGIT_NUMBER) {
                out.append((char) ('0' + Character.digit(cp, 10)));
            } else {
                out.appendCodePoint(cp == 0x2019 || cp == 0x2018 || cp == '`' ? '\'' : cp);
            }
        });
        return out.toString();
    }

    private static String grouped(String digits) {
        return String.format(Locale.ROOT, "%,d", Long.parseLong(digits));
    }

    /** Whether a number standing alone is written as people write money: a long one is, only when it is round. */
    private static boolean money(String number) {
        String digits = number.replaceAll("[, ]", "");
        if (number.contains(" ") && !digits.endsWith("000")) {
            return false;
        }
        // Nine digits or more that begin as a phone number does are one, whatever they end in: 772 100 000, 256 772 100
        // 000.
        boolean phone = digits.length() >= 9 && (digits.startsWith("7") || digits.startsWith("256"));
        if (digits.startsWith("0") || phone || TypedNumbers.isYear(number)) {
            return false;
        }
        return digits.length() <= 6
                || digits.length() == 7 && number.contains(",")
                || digits.length() <= 8 && digits.endsWith("000")
                || digits.length() <= 12 && digits.endsWith("00000");
    }

    /**
     * A sum that can be nothing else: grouped by commas as typed, and round. Any other number of four to six figures, "345678", may
     * be a sum or the end of a phone number, and is judged by what else stands in the question.
     */
    private static boolean clearly(String typed) {
        return typed.contains(",") && typed.endsWith("000");
    }

    /** The first of the characters that stand for a name or a loan number already found, one for each. */
    private static final char MARK = '\uE100';

    /** The marks among some text that is taken out: what they stand for stays in the question. */
    private static String marks(String text) {
        return text.chars()
                .filter(c -> c >= MARK && c <= '\uF8FF')
                .mapToObj(c -> " " + (char) c)
                .collect(Collectors.joining());
    }

    private static String without(Pattern shape, String text) {
        return shape.matcher(text).replaceAll(m -> Matcher.quoteReplacement(" " + TAKEN_OUT + marks(m.group()) + " "));
    }

    /** Figures of the whole question, in figures or in words, that are neither a year in its place nor clearly a sum. */
    private static int loose(String text) {
        String rest = SUM.matcher(IN_PLACE.matcher(text).replaceAll(" "))
                .replaceAll(m -> clearly(m.group(1)) ? " " : Matcher.quoteReplacement(m.group()));
        return figures(rest);
    }

    /** Whether a number may still be a sum though many figures stand in the question: it is round, and no other number is long. */
    private static boolean alone(String text, java.util.regex.MatchResult m) {
        if (clearly(m.group(1))) {
            return true;
        }
        String rest = text.substring(0, m.start()) + " ; " + text.substring(m.end());
        return m.group(1).endsWith("000")
                && loose(rest) < 5
                && TypedNumbers.wordsOf(SUM.matcher(rest)
                                .replaceAll(x -> clearly(x.group(1)) ? " " : Matcher.quoteReplacement(x.group())))
                        .stream()
                        .noneMatch(w -> w.matches("[0-9]{3,}") && !TypedNumbers.isYear(w));
    }

    /**
     * Whether a sum may be the rest of a phone number that began with 0, "07 ... 85754000": together they are as many figures as one
     * has. Beside a whole phone number, 0772 123 456, a sum is a sum.
     */
    private static boolean besideZero(String text, java.util.regex.MatchResult m) {
        String rest = text.substring(0, m.start()) + " ; " + text.substring(m.end());
        rest = TYPED_DATES.matcher(IN_PLACE.matcher(rest).replaceAll(" ")).replaceAll(" ");
        int left = loose(rest);
        return STARTS_WITH_ZERO.matcher(rest).find()
                && left < PHONE_FIGURES
                && left + m.group(1).replaceAll("\\D", "").length() >= PHONE_FIGURES;
    }

    private static final int PHONE_FIGURES = 9;
    private static final Pattern STARTS_WITH_ZERO = Pattern.compile("(?<![\\d.,])0\\d*");

    /** "Okot 12 may be late": before one of these, "may" is no month. */
    private static final String MAY_DO =
            "(?:be|have|not|never|still|also|even|just|pay|repay|owe|default|delay|come|go|get|give|take"
                    + "|need|want|ask|miss|fail|lose|borrow|return|clear|finish|settle|call|send|bring|run|stop|start|leave|see|say|make"
                    + "|do|find|become|end|refuse|request|apply|qualify|deserve|receive|require|top|sell|move|die)";

    private static final String MAY = "may(?!\\s+" + MAY_DO + "\\b)";

    private static final String MONTH = "(?:jan|feb|mar|apr|" + MAY + "|jun|jul|aug|sep|oct|nov|dec)\\p{L}*";

    /** Days and years where they stand as such: in a date, beside a month, or a year after a word such as "in". */
    private static final Pattern IN_PLACE =
            Pattern.compile("(?i)(?<!\\d)(?:0?[1-9]|[12]\\d|3[01])[/.-](?:0?[1-9]|1[0-2])[/.-]20\\d{2}(?!\\d)"
                    + "|(?<![\\p{N}\\p{L}])(?:\\d{1,2}(?:\\s+(?:to|and)\\s+\\d{1,2})?\\s+)?" + MONTH
                    + "(?:\\s+20\\d{2}(?!\\d))?"
                    + "|\\b(?:in|of|since|during|year|before|after|until)\\s+20\\d{2}(?!\\d)");

    /** Counts of days or months, "the last 7, 14, 30 and 60 days", and days alone, "from 1/12 to 15/12". */
    private static final Pattern COUNTS = Pattern.compile(
            "(?i)(?<![\\p{N}\\p{L}])[1-9]\\d{0,2}(?:(?:\\s*,\\s*|\\s+and\\s+|\\s+or\\s+|\\s+to\\s+)[1-9]\\d{0,2}){0,3}"
                    + "\\s+(?:days?|weeks?|months?|years?)\\b");

    private static final Pattern DAYS_ALONE =
            Pattern.compile("(?<![\\d/.-])(?:0?[1-9]|[12]\\d|3[01])/(?:0?[1-9]|1[0-2])(?:/2\\d)?(?![\\d/.-])");

    private static final Pattern TYPED_DATES = Pattern.compile(
            "(?<![\\d/.-])(?:0?[1-9]|[12]\\d|3[01])[/.-](?:0?[1-9]|1[0-2])[/.-]2(?:0\\d{2}|\\d)(?![\\d/.-]*\\d)|"
                    + DAYS_ALONE.pattern());

    private static final Pattern STAYS =
            Pattern.compile("(?:" + IN_PLACE.pattern() + ")|(?:" + COUNTS.pattern() + ")|(\\d+)");

    /**
     * The question once more, as a whole. Where one number was taken out, the others may be more of it; and seven figures or more that
     * are left, those of the names that were found counted too, may be one that was split up well. Then every figure goes but those
     * that stand as a date or a count of days: in doubt a number is left out, and the person is told.
     *
     * @param named the figures typed in names that were found
     */
    private static String doubtful(String text, int named) {
        String rest = COUNTS.matcher(IN_PLACE.matcher(text).replaceAll(" ")).replaceAll(" ");
        int left = figures(rest);
        if (figures(DAYS_ALONE.matcher(rest).replaceAll(" ")) == 0 && named == 0) {
            left = 0;
        }
        return left > 0 && (left + named >= 7 || text.contains(TAKEN_OUT))
                ? STAYS.matcher(text)
                        .replaceAll(
                                m -> Matcher.quoteReplacement(m.group(1) == null ? m.group() : " " + TAKEN_OUT + " "))
                : text;
    }

    /** Figures joined to letters, "tel077", and those in words count as well. */
    private static int figures(String text) {
        return TypedNumbers.wordsOf(text.replaceAll("(?<=\\p{L})(?=\\d)|(?<=\\d)(?=\\p{L})", " ")).stream()
                .mapToInt(w -> Math.max(0, TypedNumbers.digits(w)))
                .sum();
    }

    private static final String UNITS = "(?:days?|weeks?|months?|years?)";

    /** What an owner counts, so that a number before it is a count. */
    private static final String COUNTED =
            "(?:people|persons?|loans?|borrowers?|customers?|clients?|members?|officers?|staff|branch(?:es)?"
                    + "|payments?|instal?lments?|times|investors?|applications?)";

    private static final String MONTH_NAME = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|" + MAY
            + "|june?|july?|aug(?:ust)?" + "|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

    /** What stands between a number and what it counts, "3 late loans", and what else is counted. */
    private static final String KIND_OF =
            "(?:late|overdue|new|old|more|other|different|running|active|unpaid|missed|open|closed|small|big)";

    private static final String COUNTED_TOO = "(?:" + COUNTED
            + "|promises?|deposits?|guarantors?|defaulters?|calls?|visits?|receipts?|savings|investments?)";

    /** After a number: "3 worst loans". */
    private static final String RANKED =
            "(?:worst|best|oldest|newest|latest|biggest|largest|smallest|highest|lowest|longest|top|most)";

    /** Numbers in words that may be part of a name typed out, "Okot two"; "one", "first" and "second" stand in too much else. */
    private static final Set<String> SPOKEN_AFTER = Set.of(
            "two",
            "three",
            "four",
            "five",
            "six",
            "seven",
            "eight",
            "nine",
            "ten",
            "eleven",
            "twelve",
            "thirteen",
            "fourteen",
            "fifteen",
            "sixteen",
            "seventeen",
            "eighteen",
            "nineteen",
            "twenty",
            "thirty",
            "forty",
            "fifty",
            "sixty",
            "seventy",
            "eighty",
            "ninety");

    /**
     * Every figure of a question, read as what an owner types: a date, a day beside its month or a year after "in", "500k", a count
     * ("3 people", "10%", "top 5"), a sum of four figures or more, or any other number.
     */
    private static final Pattern FIGURE = Pattern.compile("(?i)(?<date>" + TYPED_DATES.pattern() + ")"
            + "|(?<place>" + IN_PLACE.pattern() + ")"
            + "|(?<short>(?<![\\p{N}\\p{L}.,])[1-9]\\d{0,2}(?:\\.\\d{1,2})?\\s?(?:k|m|bn|mil|thousand|million|billion)\\b)"
            + "|(?<count>(?<![.,])(?:" + COUNTS.pattern()
            + "|(?<![\\p{N}\\p{L}.,])[1-9]\\d{0,2}(?:\\.\\d{1,2})?\\s?(?:%|percent\\b|per cent\\b)"
            + "|(?<![\\p{N}\\p{L}.,])[1-9]\\d{0,2}\\s+(?:new\\s+|late\\s+|more\\s+|other\\s+)?" + COUNTED + "\\b"
            + "|\\b(?:top|first|last|next|best|worst|biggest|largest)\\s+[1-9]\\d?(?![\\p{N}\\p{L}.,/]|[^\\p{L}\\d]{1,5}\\d)))"
            + "|(?<sum>(?<![\\d.,])(?:\\d{1,3}(?:,\\d{3})+(?!,?\\d)|\\d{1,3}(?: \\d{3})+(?! ?\\d)|\\d{4,12}(?!,?\\d)))"
            + "|(?<other>\\d+(?:\\.\\d{1,2}(?!\\d))?)");

    private static final Pattern PHONE_LONG = Pattern.compile("(?:256)?[2-7]\\d{8}");

    /**
     * The question with its sums grouped when every figure in it is of an everyday kind, else null, and then {@link #numbers} judges
     * it (review of PR #1423). "Compare 2025 with 2026" and "between 100000 and 500000" hold as many figures as a phone number and are
     * none: round sums, up to three whole years, dates and counts, with next to nothing beside them. No number may begin with 0 or +, and figures
     * that are together as many as a phone number has pass only as round sums and counts with words between them.
     */
    private static String everydayFigures(String text) {
        if (text.contains(TAKEN_OUT)
                || ID_NUMBER.matcher(text).find()
                || text.matches("(?s).*\\+[^\\p{L}\\d]{0,5}\\d.*")) {
            return null;
        }
        StringBuilder out = new StringBuilder();
        StringBuilder all = new StringBuilder();
        StringBuilder words = new StringBuilder();
        int years = 0;
        int dates = 0;
        int other = 0;
        int notRound = 0;
        boolean odd = false;
        boolean apart = true;
        boolean touching = false;
        int end = -1;
        Matcher m = FIGURE.matcher(text);
        while (m.find()) {
            words.append(text, Math.max(end, 0), m.start()).append(" ; ");
            // "500k, 300k": the letter of the first parts them.
            String gap = end < 0 ? "," : text.substring(end - 1, m.start());
            boolean word = end < 0 || gap.chars().anyMatch(Character::isLetter);
            apart &= word;
            // "10000 20300" is one number in two parts, "10000, 20300" is two.
            touching |= !word && !gap.contains(",");
            end = m.end();
            if (m.group("place") != null) {
                continue;
            }
            if (m.group("date") != null) {
                dates++;
                continue;
            }
            String digits = m.group().replaceAll("\\D", "");
            boolean plainCount = m.group("count") != null
                    && (digits.length() < 3 || digits.endsWith("0") || m.group().matches("(?is).*" + UNITS));
            all.append(plainCount ? "" : digits);
            String before = text.substring(0, m.start());
            if (m.group("sum") != null) {
                String typed = m.group("sum");
                if (TypedNumbers.isYear(typed)) {
                    years++;
                } else if (money(typed) && digits.endsWith("00")) {
                    notRound += typed.contains(",") || digits.endsWith("000") ? 0 : 1;
                    m.appendReplacement(out, grouped(digits));
                } else {
                    return null;
                }
                if (before.matches("(?s).*\\p{L}") && !before.matches("(?is).*\\b(?:ugx|ush|shs?)")) {
                    return null;
                }
            } else if (m.group("other") != null) {
                boolean joined = before.matches("(?s).*\\p{L}")
                        || text.substring(end).matches("(?is)\\p{L}.*")
                                && !text.substring(end).matches("(?is)(?:st|nd|rd|th)\\b.*");
                if (joined || digits.startsWith("0") || digits.length() > 2) {
                    return null;
                }
                other += digits.length();
                odd = true;
            } else if (digits.length() > 2 && !digits.endsWith("0")) {
                odd = true;
            }
        }
        if (end < 0) {
            return null;
        }
        int spoken = figures(words.append(text.substring(end)).toString());
        boolean phone = PHONE_LONG.matcher(all).matches() && (!apart || odd || years > 0 || notRound > 1);
        if (phone
                || spoken > 2
                || other > 0 && !apart
                || touching && years * 4 != all.length()
                || other + spoken > 3
                || years > 3
                || years * 4 + other + spoken >= 7 && other + spoken > 0
                || dates > 2
                || dates > 0 && (!apart || years > 0 || other > 0 || notRound > 0)) {
            return null;
        }
        return m.appendTail(out).toString();
    }

    /** The text without any number that could be a phone, ID or account number; sums of money come out grouped. */
    static String numbers(String text) {
        return numbers(text, 0);
    }

    /** @param named the figures typed in names that were found, which may be the first of a phone number */
    private static String numbers(String text, int named) {
        String everyday = everydayFigures(text);
        if (everyday != null) {
            return everyday;
        }
        List<String> sums = new ArrayList<>();
        // All the figures of the question count together, on whichever side of a name or a word they stand.
        boolean many = loose(text) + named >= 7;
        // A private character, which is neither a word nor a digit to what reads the rest.
        String t = SUM.matcher(ID_NUMBER.matcher(text).replaceAll(" " + TAKEN_OUT + " "))
                .replaceAll(m -> {
                    if (m.group(1).length() == 2 && !many) {
                        // Part of a name, "Borrower 02", not the beginning of a phone number: nothing stands beside it.
                        sums.add(m.group(1));
                        return "\uE000";
                    }
                    if (!money(m.group(1)) || (many && !alone(text, m)) || besideZero(text, m)) {
                        return Matcher.quoteReplacement(m.group());
                    }
                    sums.add(grouped(m.group(1).replaceAll("[, ]", "")));
                    return "\uE000";
                });
        t = without(NINE, without(PHONE, t));
        for (String found = TypedNumbers.longNumber(t); found != null; found = TypedNumbers.longNumber(t)) {
            String before = t;
            for (String word : TypedNumbers.wordsOf(found)) {
                t = Pattern.compile("(?<![\\p{L}\\p{N}])" + Pattern.quote(word) + "(?![\\p{L}\\p{N}])")
                        .matcher(t)
                        .replaceFirst(" " + TAKEN_OUT + " ");
            }
            if (t.equals(before)) {
                t = t.replaceAll("\\d", " ");
            }
        }
        t = doubtful(t, named);
        StringBuilder out = new StringBuilder();
        int next = 0;
        for (char c : t.replaceAll("(?:\\s*\\[number taken out\\][\\s.,/_+()-]*)+", " " + TAKEN_OUT + " ")
                .toCharArray()) {
            out.append(c == '\uE000' && next < sums.size() ? sums.get(next++) : String.valueOf(c));
        }
        return out.toString();
    }

    /** One word of the question, or an end mark. */
    private record Piece(String text, String lower, boolean first) {}

    /**
     * @param codes the conversation's codes, which a name found here is added to
     * @param chosen what the person chose for a word that fitted several, lower case word to id
     */
    static Cleaned clean(String raw, Directory directory, AskCodes codes, Map<String, UUID> chosen) {
        String s = normalise(raw).replaceAll("[\\uE000-\\uF8FF]", " ");
        s = LINK.matcher(s).replaceAll(" ");
        // "Shs.500,000", as many write it: the full stop is no part of the number.
        s = s.replaceAll("(?i)\\b(ugx|ush|shs?)\\.(?=\\s*\\d)", "$1 ");
        s = EMAIL.matcher(s).replaceAll(" " + TAKEN_OUT + " ");
        // A loan number is the business's own code, which often looks like one of the shapes below.
        Map<String, UUID> loanNumbers = new HashMap<>();
        directory.loanNumbers().forEach((no, member) -> loanNumbers.put(no.toLowerCase(Locale.ROOT), member));
        List<String> coded = new ArrayList<>();
        Numbered numbered = numbered(s, directory, codes, chosen, coded);
        if (numbered.choice() != null) {
            return new Cleaned(null, numbered.choice(), List.of(), Map.of(), false, false, changes(s));
        }
        StringBuilder kept = new StringBuilder();
        for (String word : numbered.text().split("(?<=\\s)|(?=\\s)")) {
            String bare = word.replaceAll("^[^\\p{L}0-9]+|[^\\p{L}0-9]+$", "");
            UUID member = bare.length() < 3 ? null : loanNumbers.get(bare.toLowerCase(Locale.ROOT));
            if (member != null && bare.chars().anyMatch(Character::isDigit)) {
                kept.append((char) (MARK + coded.size()));
                coded.add(codes.of('M', member) + "'s loan");
            } else {
                kept.append(word);
            }
        }
        StringBuilder out = new StringBuilder();
        List<String> unknown = new ArrayList<>();
        Map<String, String> read = new LinkedHashMap<>();
        Map<String, String> picked = new LinkedHashMap<>();
        boolean left = false;
        int words = 0;
        int strange = 0;
        {
            // The whole question at once: judged piece by piece, a phone number split round a name was let through.
            List<Piece> pieces = pieces(numbers(kept.toString(), numbered.figures()));
            Names names = new Names(directory);
            for (int p = 0; p < pieces.size(); ) {
                Piece piece = pieces.get(p);
                if (piece.text().charAt(0) >= MARK && piece.text().charAt(0) <= '\uF8FF') {
                    out.append(' ').append(coded.get(piece.text().charAt(0) - MARK));
                    p++;
                    continue;
                }
                if (!Character.isLetter(piece.lower().codePointAt(0))) {
                    boolean plain = piece.text().equals(TAKEN_OUT)
                            || AMOUNT.matcher(piece.text()).matches()
                                    && (!piece.text().matches("\\d{4,}\\p{L}*") || TypedNumbers.isYear(piece.text()))
                            || piece.text().length() == 1;
                    out.append(plain && piece.text().matches("[?.!,%:;]") ? "" : " ")
                            .append(plain ? piece.text() : TAKEN_OUT);
                    p++;
                    continue;
                }
                words++;
                Names.Run run = names.at(pieces, p);
                if (run != null) {
                    String said = run.said(pieces, p);
                    // "Mukasa John 3" is not Mukasa John while there is a Mukasa John 2, nor "Okot 45" Okot 77.
                    Names.After after = names.after(run, pieces, p, said);
                    List<Candidate> all = after.all();
                    List<Candidate> fits = all;
                    UUID pick = chosen.get(said);
                    if (pick != null) {
                        fits = fits.stream().filter(c -> c.id().equals(pick)).toList();
                    }
                    if (fits.size() != 1 || (after.ask() && pick == null)) {
                        return new Cleaned(null, new Choice(said, all), List.of(), Map.of(), false, false, changes(s));
                    }
                    Candidate c = fits.getFirst();
                    out.append(' ').append(codes.of(c.kind(), c.id()));
                    int took = run.length() + after.number();
                    if (after.number() > 0) {
                        // The number is dropped, so the person is told whom it was read as.
                        String typed = pieces.subList(p, p + took).stream()
                                .map(Piece::text)
                                .collect(Collectors.joining(" "));
                        left |= typed.contains(TAKEN_OUT);
                        picked.put(typed.contains(TAKEN_OUT) ? said : typed, c.name());
                    }
                    p += took;
                    continue;
                }
                String known = everyday(piece);
                if (known == null) {
                    strange++;
                    unknown.add(piece.text());
                    if (!out.toString().endsWith(UNKNOWN)) {
                        out.append(' ').append(UNKNOWN);
                    }
                } else {
                    out.append(' ').append(known);
                    if (!known.equals(piece.lower()) && !SHORT.containsKey(piece.lower())) {
                        read.put(piece.text(), known);
                    }
                }
                p++;
            }
        }
        boolean foreign = strange >= 2 && strange * 2 >= words;
        String sent = out.toString().replaceAll("\\s+", " ").strip();
        read.forEach(picked::putIfAbsent);
        return new Cleaned(
                foreign ? null : sent,
                null,
                List.copyOf(unknown),
                picked,
                left || sent.contains(TAKEN_OUT),
                foreign,
                changes(s));
    }

    /** @param text the question with each full name that has a number in it as a mark for its code */
    private record Numbered(String text, Choice choice, int figures) {}

    /**
     * What may stand after the last figure of a name: no more figures, a sum that can be nothing else, a date, or a count.
     * "John 2 500,000" is John 2 and a sum; "John 772 345678" may be the beginning of a phone number, so no name takes its first figures.
     */
    private static final String ENDS =
            "(?![\\p{L}\\p{N}])(?=[^\\p{L}\\p{N}]*(?:$|\\p{L})|\\s{1,2}\\d{1,3}(?:,\\d{3})*,000(?![\\d,]|"
                    + "[^\\p{L}\\d]{1,5}\\d)|\\s{1,2}[1-9]\\d{0,2}\\s+(?:" + UNITS + "|" + RANKED + "|(?:" + KIND_OF
                    + "\\s+)?" + COUNTED_TOO
                    + ")\\b|\\s{1,2}[1-9]\\d{0,2}(?:\\.\\d{1,2})?\\s?(?:%|(?:k|m|million|percent)\\b)"
                    + "|\\s{1,2}(?:0?[1-9]|[12]\\d|3[01])(?:\\s+(?:to|and)\\s+\\d{1,2})?\\s+" + MONTH_NAME + "\\b"
                    + "|\\s{1,2}(?:" + TYPED_DATES.pattern() + "))";

    /** And before it: no figures that the figures of a name could belong to. */
    private static final String GOES_ON = "(?!,\\d{3})(?=[^\\p{L}\\p{N}]{1,5}\\d)";

    private static final String BEGINS = "(?<![\\p{L}\\p{N}])(?<!\\d[^\\p{L}\\p{N}]{1,5})";

    /**
     * The full names that have a number in them, found before the numbers are looked at: "0057" of a name is taken for the beginning
     * of a phone number, and without it every name of that kind is the same. The whole name must stand there, leading zeros apart; the
     * one written exactly so wins, and people of the very same name are offered. Only the code leaves, whatever the number is.
     */
    private static Numbered numbered(
            String text, Directory directory, AskCodes codes, Map<String, UUID> chosen, List<String> coded) {
        List<Candidate> with = new ArrayList<>();
        String low = text.toLowerCase(Locale.ROOT);
        java.util.function.BiConsumer<Character, List<Named>> add = (kind, all) -> all.stream()
                .filter(n -> n.name().chars().anyMatch(Character::isDigit))
                .map(n -> new Candidate(kind, n.id(), n.name(), n.branchId()))
                .filter(c -> letters(c).stream().anyMatch(w -> !DAYS_AND_MONTHS.contains(w)))
                .filter(c -> letters(c).stream().allMatch(low::contains))
                .forEach(with::add);
        add.accept('M', directory.members());
        add.accept('O', directory.staff());
        add.accept('B', directory.branches());
        // The longest first: "Mukasa John 22" before "Mukasa John 2".
        with.sort(java.util.Comparator.comparingInt((Candidate c) -> c.name().length())
                .reversed());
        Map<Candidate, Pattern> patterns = new LinkedHashMap<>();
        with.forEach(c -> patterns.put(c, whole(c.name())));
        String s = text;
        int figures = 0;
        for (Pattern p : new LinkedHashSet<>(patterns.values())) {
            Matcher m = p.matcher(s);
            StringBuilder out = new StringBuilder();
            while (m.find()) {
                String said = m.group(1);
                List<Candidate> fits = patterns.entrySet().stream()
                        .filter(e -> e.getValue().matcher(said).matches())
                        .map(Map.Entry::getKey)
                        .toList();
                List<Candidate> written = fits.stream()
                        .filter(c -> plain(c.name()).equals(plain(said)))
                        .toList();
                List<Candidate> who = written.isEmpty() ? fits : written;
                UUID pick = chosen.get(plain(said));
                if (pick != null) {
                    who = who.stream().filter(c -> c.id().equals(pick)).toList();
                }
                if (who.size() != 1) {
                    return new Numbered(null, new Choice(plain(said), written.isEmpty() ? fits : written), 0);
                }
                coded.add(codes.of(who.getFirst().kind(), who.getFirst().id()) + (m.group(2) == null ? "" : "'s"));
                figures += said.replaceAll("\\D", "").length();
                m.appendReplacement(out, String.valueOf((char) (MARK + coded.size() - 1)));
            }
            s = m.appendTail(out).toString();
        }
        // "John 2 500 000" may be John 2 and a sum, or John and a larger one: who is meant is asked, and the figures
        // stay figures.
        for (Candidate c : with) {
            Matcher m = Pattern.compile(
                            BEGINS + asTyped(c.name()) + GOES_ON, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE)
                    .matcher(s);
            if (!m.find()) {
                continue;
            }
            String said = String.join(" ", letters(c));
            List<Candidate> who = java.util.stream.Stream.concat(
                            java.util.stream.Stream.concat(
                                    directory.members().stream()
                                            .map(n -> new Candidate('M', n.id(), n.name(), n.branchId())),
                                    directory.staff().stream()
                                            .map(n -> new Candidate('O', n.id(), n.name(), n.branchId()))),
                            directory.branches().stream().map(n -> new Candidate('B', n.id(), n.name(), n.branchId())))
                    .filter(x -> letters(x).equals(letters(c)))
                    .toList();
            UUID pick = chosen.get(said);
            // One person alone has this name, and it stands there whole: there is nothing to ask.
            Candidate picked = who.size() == 1
                    ? who.getFirst()
                    : who.stream().filter(x -> x.id().equals(pick)).findFirst().orElse(null);
            if (picked == null) {
                return new Numbered(null, new Choice(said, who), 0);
            }
            // The person is known now. The number in their name is part of it; figures typed after it are judged like
            // any.
            int end = m.start();
            Matcher own = Pattern.compile(
                            asTyped(picked.name()) + "(?!,\\d{3}|[\\p{L}\\p{N}])",
                            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE)
                    .matcher(s.substring(m.start()));
            if (own.lookingAt()) {
                end += own.end();
                figures += own.group().replaceAll("\\D", "").length();
            } else {
                Matcher digit = Pattern.compile("\\d").matcher(m.group());
                end += digit.find() ? digit.start() : m.group().length();
            }
            coded.add(codes.of(picked.kind(), picked.id()));
            s = s.substring(0, m.start()) + (char) (MARK + coded.size() - 1) + " " + s.substring(end);
        }
        return new Numbered(s, null, figures);
    }

    private static List<String> letters(Candidate c) {
        return TypedNumbers.wordsOf(plain(c.name())).stream()
                .filter(w -> w.chars().anyMatch(Character::isLetter))
                .toList();
    }

    private static String plain(String name) {
        return String.join(" ", TypedNumbers.wordsOf(normalise(name).toLowerCase(Locale.ROOT)));
    }

    /** The name as it may be typed: any marks between its words, "No. 2" for 2, and leading zeros left out. */
    private static String asTyped(String name) {
        StringBuilder words = new StringBuilder();
        for (String w : TypedNumbers.wordsOf(normalise(name))) {
            boolean number = w.matches("[0-9]+");
            if (!words.isEmpty()) {
                words.append("[^\\p{L}\\p{N}\\uE100-\\uF8FF]{1,3}")
                        .append(number ? "(?:(?:no|nr|number)[^\\p{L}\\p{N}]{1,3})?" : "");
            }
            words.append(number ? "0*" + w.replaceFirst("^0+(?=.)", "") : Pattern.quote(w));
        }
        return words.toString();
    }

    private static Pattern whole(String name) {
        return Pattern.compile(
                BEGINS + "(" + asTyped(name) + ")('s)?" + ENDS, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    }

    /** An order to change something, by its first words. "Send me the list" and "add up" ask for an answer. */
    private static final Pattern CHANGE = Pattern.compile(
            "(?i)^\\W*(?:(?:please|pls|plz|kindly|can you|could you|i want to|i want you to"
                    + "|help me(?: to)?|let us|just|now|go and)\\W+)*(?:write[ -]?off|delete|remove|cancel|approve|reject|disburse|waive|reverse"
                    + "|reschedule|close|edit|update|change(?! in\\b| of\\b| from\\b| since\\b)|correct|record (?:a|an|the|this|that|his|her|their|payment|repayment)|enter|transfer|pay out|send(?! me| us)|add(?! up))\\b.*");

    static boolean changes(String text) {
        return CHANGE.matcher(text.replace('\n', ' ')).matches();
    }

    private static List<Piece> pieces(String text) {
        List<Piece> out = new ArrayList<>();
        Matcher m = TOKEN.matcher(text);
        boolean first = true;
        while (m.find()) {
            String word = m.group();
            // "Nakato's" is Nakato; "borrowers'" is borrowers.
            String bare = word.replaceAll("'(?:s|S)?$", "");
            out.add(new Piece(
                    bare.isEmpty() ? word : bare, bare.replace("'", "").toLowerCase(Locale.ROOT), first));
            first = word.matches("[?.!:;]");
        }
        out.removeIf(p -> p.lower().isEmpty());
        return out;
    }

    /**
     * The everyday word a typed one is, or the word of lending it is nearest to; null when it may be a name. Only words of lending
     * are put right: near any everyday word at all, "juma" would be read as "jump" and nobody would be asked who Juma is.
     */
    static String everyday(Piece piece) {
        String w = piece.lower();
        if (SHORT.containsKey(w)) {
            return SHORT.get(w);
        }
        if (EVERYDAY.contains(w)) {
            return w;
        }
        if (GIVEN_NAMES.contains(w)) {
            return null;
        }
        for (String[] ending : new String[][] {
            {"ies", "y"}, {"es", ""}, {"s", ""}, {"ed", ""}, {"ed", "e"}, {"ing", ""}, {"ing", "e"}, {"ly", ""}
        }) {
            if (w.length() > ending[0].length() + 2
                    && w.endsWith(ending[0])
                    && EVERYDAY.contains(w.substring(0, w.length() - ending[0].length()) + ending[1])) {
                return w;
            }
        }
        // A capital inside a sentence is a name far more often than a misspelling.
        boolean capital = Character.isUpperCase(piece.text().codePointAt(0))
                && !piece.first()
                && !piece.text().equals(piece.text().toUpperCase(Locale.ROOT));
        if (capital || w.length() < 4) {
            return null;
        }
        int allowed = w.length() >= 8 ? 2 : 1;
        String best = null;
        int least = allowed + 1;
        for (String e : LENDING_BY_FIRST.getOrDefault(w.substring(0, 1), List.of())) {
            if (Math.abs(e.length() - w.length()) <= allowed) {
                int d = distance(w, e, least);
                if (d < least) {
                    least = d;
                    best = e;
                }
            }
        }
        return least <= allowed ? best : null;
    }

    /** Whether a word is one that may leave as it stands. */
    static boolean known(String word) {
        return EVERYDAY.contains(word) || word.equals(everyday(new Piece(word, word, true)));
    }

    /** The words a misspelling may be read as: those questions about a lending business are made of. */
    private static final Map<String, List<String>> LENDING_BY_FIRST =
            Arrays.stream("""
            loan loans late lately paid pays paying payment payments owes owed owing money amount amounts month months week weeks
            year years today tomorrow yesterday daily weekly monthly borrower borrowers customer customers client clients member
            members people person officer officers staff branch branches business income expense expenses profit profits loss
            losses savings investor investors investment investments interest balance balances cash bank penalty penalties fees
            overdue arrears default defaulters defaulting collect collected collecting collection collections received receive
            lend lending lent borrow borrowed given repay repaid repayment repayments instalment instalments installment
            installments promise promised promises application applications approve approved waiting finish finished completed
            guarantor guarantors principal total totals doing going coming growing performing performance which where when what
            whose should could would much many most more worst worse best better everyone everybody nobody someone call calls
            this that these those last next first highest lowest biggest largest longest compare compared between because about
            after before again another other give show list tell expect expected happen happened change changed increase
            increased decrease decreased reduce reduced problem problems worry worried afford spend spent spending salary
            salaries earn earned earning since still have does will with from january february march april june july august
            september october november december monday tuesday wednesday thursday friday saturday
            """.strip().split("\\s+")).collect(Collectors.groupingBy(w -> w.substring(0, 1)));

    /** Edits between two words, a swap of neighbours counting once; stops early past {@code most}. */
    static int distance(String a, String b, int most) {
        int[][] d = new int[a.length() + 1][b.length() + 1];
        for (int i = 0; i <= a.length(); i++) {
            int least = Integer.MAX_VALUE;
            for (int j = 0; j <= b.length(); j++) {
                if (i == 0 || j == 0) {
                    d[i][j] = i + j;
                } else {
                    int same = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                    d[i][j] = Math.min(Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1), d[i - 1][j - 1] + same);
                    if (i > 1 && j > 1 && a.charAt(i - 1) == b.charAt(j - 2) && a.charAt(i - 2) == b.charAt(j - 1)) {
                        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
                    }
                }
                least = Math.min(least, d[i][j]);
            }
            if (least > most) {
                return least;
            }
        }
        return d[a.length()][b.length()];
    }

    /** The names of the business, by word. */
    private static final class Names {

        private static final Set<String> PLACE_WORDS = Set.of(
                "branch",
                "office",
                "shop",
                "store",
                "town",
                "main",
                "head",
                "new",
                "old",
                "the",
                "market",
                "business",
                "loans",
                "loan",
                "money",
                "lending",
                "city",
                "road",
                "street");

        private final Map<String, Set<Candidate>> byWord = new LinkedHashMap<>();
        private final Map<Candidate, List<String>> wordsOf = new HashMap<>();

        /** @param length how many words of the question it took */
        record Run(int length, List<Candidate> fits) {

            String said(List<Piece> pieces, int at) {
                return pieces.subList(at, at + length).stream()
                        .map(Piece::lower)
                        .collect(Collectors.joining(" "));
            }
        }

        Names(Directory directory) {
            directory.members().forEach(m -> add('M', m));
            directory.staff().forEach(m -> add('O', m));
            directory.branches().forEach(m -> add('B', m));
        }

        private void add(char kind, Named named) {
            Candidate c = new Candidate(kind, named.id(), named.name(), named.branchId());
            List<String> words = new ArrayList<>();
            Matcher m = Pattern.compile("[\\p{L}\\p{M}][\\p{L}\\p{M}']*|\\d+").matcher(normalise(named.name()));
            while (m.find()) {
                String w = m.group().replace("'", "").toLowerCase(Locale.ROOT);
                words.add(w);
                if (w.length() >= 3 && Character.isLetter(w.codePointAt(0))) {
                    byWord.computeIfAbsent(w, k -> new LinkedHashSet<>()).add(c);
                }
            }
            wordsOf.put(c, words);
        }

        /** The name that starts at this word, or null. */
        Run at(List<Piece> pieces, int at) {
            Piece piece = pieces.get(at);
            boolean everyday = EVERYDAY.contains(piece.lower()) || SHORT.containsKey(piece.lower());
            Set<Candidate> fits = byWord.get(piece.lower());
            if (fits == null) {
                fits = everyday || everyday(piece) != null ? null : alike(piece.lower());
            }
            if (fits == null && !everyday && everyday(piece) == null && at + 1 < pieces.size()) {
                // "Veka Mosengo": the surname is a name, and the word before it is nearly the first name of somebody
                // who has it.
                fits = near(byWord.getOrDefault(pieces.get(at + 1).lower(), Set.of()), piece.lower());
            }
            if (fits == null || fits.isEmpty()) {
                return null;
            }
            fits = new LinkedHashSet<>(fits);
            int length = 1;
            boolean strange = !everyday;
            while (at + length < pieces.size()) {
                String next = pieces.get(at + length).lower();
                Set<Candidate> both = fits.stream()
                        .filter(c -> wordsOf.get(c).contains(next))
                        .collect(Collectors.toCollection(LinkedHashSet::new));
                if (both.isEmpty()
                        && Character.isLetter(next.codePointAt(0))
                        && everyday(pieces.get(at + length)) == null) {
                    both = near(fits, next);
                    if (both.isEmpty()) {
                        // "Veska Kranz" is not Veska Mosengo: a name that goes on with a word nobody has is nobody of
                        // ours.
                        List<String> whole = words(pieces, at, length);
                        boolean full =
                                fits.stream().anyMatch(c -> wordsOf.get(c).equals(whole));
                        if (full || byWord.containsKey(next)) {
                            break;
                        }
                        return null;
                    }
                }
                if (both.isEmpty()) {
                    break;
                }
                fits = both;
                strange |= !EVERYDAY.contains(next);
                length++;
            }
            int took = length;
            List<String> said = words(pieces, at, took);
            List<Candidate> exact =
                    fits.stream().filter(c -> wordsOf.get(c).equals(said)).toList();
            List<Candidate> places = fits.stream()
                    .filter(c -> c.kind() == 'B'
                            && !own(said).isEmpty()
                            && own(wordsOf.get(c)).equals(own(said)))
                    .toList();
            if (places.size() == 1) {
                return new Run(took, places);
            }
            if (!strange) {
                // Everyday words alone: a name only when they are the whole of one, or one word said with a capital.
                boolean capital = Character.isUpperCase(piece.text().codePointAt(0)) && !piece.first();
                boolean named =
                        took >= 2 ? !exact.isEmpty() || capital : capital && !DAYS_AND_MONTHS.contains(piece.lower());
                if (!named) {
                    return null;
                }
            }
            return new Run(took, exact.size() == 1 ? exact : List.copyOf(fits));
        }

        /**
         * @param all whom the name may mean
         * @param ask they are asked about, also when there is one: "Okot 45" is not Okot 77 because no other Okot is there
         * @param number how many pieces the number after the name takes, which goes with the name once the person is picked
         */
        record After(List<Candidate> all, boolean ask, int number) {}

        private static final Set<String> MONEY =
                Set.of("lend", "lent", "give", "gave", "pay", "charge", "refund", "advance");

        /**
         * What a number right after a name does to it: those who have the same name with a number in it may be meant too, and a name
         * nobody has with that number is asked about. A sum, a date, a share or a count of something is no part of a name.
         */
        After after(Run run, List<Piece> pieces, int start, String said) {
            int end = start + run.length();
            After none = new After(run.fits(), false, 0);
            int at = end;
            while (at < pieces.size()
                    && Set.of("no", "nr", "number", ".").contains(pieces.get(at).lower())
                    && at - end < 2) {
                at++;
            }
            if (at >= pieces.size() || said.chars().anyMatch(Character::isDigit)) {
                return none;
            }
            String next = pieces.get(at).text();
            boolean taken = next.equals(TAKEN_OUT);
            boolean spoken = SPOKEN_AFTER.contains(pieces.get(at).lower());
            if (!taken && !spoken && !Character.isDigit(next.charAt(0))) {
                return none;
            }
            int past = at + 1;
            while (spoken
                    && past < pieces.size()
                    && TypedNumbers.digits(pieces.get(past).lower()) >= 0) {
                past++;
            }
            String then = past < pieces.size() ? pieces.get(past).lower() : "";
            String last = past + 1 < pieces.size() ? pieces.get(past + 1).lower() : "";
            boolean other = clearly(next)
                    || TypedNumbers.isYear(next)
                    || next.matches("(?i)[0-9.]+(?:k|m|bn|st|nd|rd|th)")
                    || then.matches("million|thousand|billion|%|percent|" + UNITS)
                    || date(
                            next,
                            pieces.subList(Math.min(past, pieces.size()), Math.min(past + 4, pieces.size())).stream()
                                    .map(Piece::lower)
                                    .collect(Collectors.joining(" ")));
            if (other) {
                return none;
            }
            List<String> words = List.of(said.split(" "));
            Set<Candidate> all = new LinkedHashSet<>(run.fits());
            wordsOf.forEach((c, of) -> {
                if (hasNumber(of)
                        && of.stream()
                                .filter(w -> !Character.isDigit(w.charAt(0)))
                                .toList()
                                .equals(words)) {
                    all.add(c);
                }
            });
            boolean small = spoken || next.matches("\\d{1,4}");
            // A long number after "Talo Brindlow" is a phone number that was left out. After "Okot", when the one Okot
            // has a number, it may have been the number of somebody else.
            boolean numbered = all.stream().anyMatch(c -> hasNumber(wordsOf.get(c)));
            // "Nakato Grace 3 worst loans", but "Nakato Grace 3 loan" may be somebody's name. And where a name does
            // have a number,
            // "Okot 45 payments" may be the payments of an Okot 45.
            boolean count = then.matches(RANKED)
                    || then.matches(COUNTED_TOO) && many(next, then)
                    || then.matches(KIND_OF) && last.matches(COUNTED_TOO) && many(next, last);
            // "Can I lend Nakato Grace 800": nobody of that name has a number, and this one is money.
            String before = start > 0 ? pieces.get(start - 1).lower() : "";
            if (before.equals("to") && start > 1) {
                before = pieces.get(start - 2).lower();
            }
            if (!numbered
                    && all.size() == 1
                    && (count || next.matches("[1-9]\\d*00") || !spoken && MONEY.contains(before))) {
                return none;
            }
            boolean ask = small || numbered;
            return new After(List.copyOf(all), ask, ask ? past - end : 0);
        }

        /** "3 loans" and "1 loan", never "3 loan". */
        private static boolean many(String number, String noun) {
            return number.equals("1") || noun.endsWith("s") || noun.matches("people|staff");
        }

        /** "5 december", "5 to 12 december", and 23/12/2026 or 5/12, whose marks are gone by now. */
        private static boolean date(String next, String rest) {
            return next.matches(DAY_OF_MONTH)
                    && rest.matches("(?:" + MONTH_NAME + "|0?[1-9]|1[0-2]|(?:and|to|or) " + DAY_OF_MONTH + " "
                            + MONTH_NAME + ")(?: .*)?");
        }

        private static final String DAY_OF_MONTH = "(?:0?[1-9]|[12]\\d|3[01])";

        private static boolean hasNumber(List<String> words) {
            return words.stream().anyMatch(w -> Character.isDigit(w.charAt(0)));
        }

        private static List<String> words(List<Piece> pieces, int at, int length) {
            return pieces.subList(at, at + length).stream().map(Piece::lower).toList();
        }

        /** Those of them with a word that is nearly this one: one letter off, two in seven or more. */
        private Set<Candidate> near(Set<Candidate> of, String word) {
            int allowed = word.length() >= 7 ? 2 : 1;
            return word.length() < 3
                    ? Set.of()
                    : of.stream()
                            .filter(c -> wordsOf.get(c).stream()
                                    .anyMatch(w -> w.length() >= 3
                                            && Math.abs(w.length() - word.length()) <= allowed
                                            && distance(word, w, allowed) <= allowed))
                            .collect(Collectors.toCollection(LinkedHashSet::new));
        }

        /** The words of a branch's name that are its own: "Kampala Main Branch" is asked about as "kampala". */
        private static List<String> own(List<String> words) {
            return words.stream().filter(w -> !PLACE_WORDS.contains(w)).toList();
        }

        /** Names a little misspelt: one letter off in five or more, two in eight or more. */
        private Set<Candidate> alike(String word) {
            if (word.length() < 5) {
                return null;
            }
            int allowed = word.length() >= 8 ? 2 : 1;
            Set<Candidate> out = new LinkedHashSet<>();
            byWord.forEach((name, who) -> {
                if (Math.abs(name.length() - word.length()) <= allowed && distance(word, name, allowed) <= allowed) {
                    out.addAll(who);
                }
            });
            return out.isEmpty() ? null : out;
        }
    }
}
