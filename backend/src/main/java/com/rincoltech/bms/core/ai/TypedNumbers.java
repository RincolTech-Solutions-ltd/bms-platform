package com.rincoltech.bms.core.ai;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Finds a phone, ID or account number in a typed question however it is split or spelled out, and leaves dates, years and day
 * counts alone (issue #1364, PR #1367). Every question that may go to a provider is read with it: Ask BMS on figures refuses the
 * question, and the assistant that looks things up takes the number out (issue #1393).
 */
public final class TypedNumbers {

    private TypedNumbers() {}

    public static final Pattern WORD = Pattern.compile("[\\p{L}\\p{N}]+");

    /** The digits each number word stands for when a number is read out, "seven seven two"; hundred and thousand add none. */
    private static final Map<String, Integer> SPOKEN = spoken();

    /** A phone or ID number has at least this many digits, however it is split or spelled. */
    static final int LONG_NUMBER = 7;

    private static final Set<String> MONTHS = words("""
            january february march april may june july august september october november december
            jan feb mar apr jun jul aug sep sept oct nov dec
            """);

    /** 05/12, 1-12, 01/12/26 or 17.12.2026, with no more digits joined to it. */
    private static final Pattern TYPED_DATE = Pattern.compile(
            "(?<![0-9][/.\\-]?|[+])([0-9]{1,2})([/.\\-])([0-9]{1,2})(?:\\2(2[0-9]|20[0-9]{2}))?(?![/.\\-]?[0-9])");

    private static final Set<String> TIME_UNITS =
            words("day days week weeks month months year years hour hours minute minutes");
    private static final Pattern YEAR = Pattern.compile("20[0-9]{2}");

    private static Set<String> words(String text) {
        return Arrays.stream(text.strip().split("\\s+")).collect(Collectors.toUnmodifiableSet());
    }

    private static Map<String, Integer> spoken() {
        Map<String, Integer> out = new HashMap<>();
        words("one two three four five six seven eight nine first second third twenty thirty forty fifty sixty"
                        + " seventy eighty ninety")
                .forEach(w -> out.put(w, 1));
        words("ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen")
                .forEach(w -> out.put(w, 2));
        words("hundred thousand").forEach(w -> out.put(w, 0));
        return Map.copyOf(out);
    }

    public static List<String> wordsOf(String text) {
        List<String> words = new ArrayList<>();
        Matcher m = WORD.matcher(text);
        while (m.find()) {
            words.add(m.group());
        }
        return words;
    }

    /**
     * The first number of the question that could be a phone, ID or account number, as typed, or null (issue #1364): a word of
     * four figures or more that is no year; a number starting with 0 that is no date, as phone numbers start; two groups of
     * figures side by side with six or more between them where one has three ("772 123", "500,000"); {@link #LONG_NUMBER} digits
     * or more in a row of numbers, in figures, in words or in both, however they are split; or as many spread through the
     * question. Not counted: dates (17 12 2026, 05/12, 01/12/26, a day beside its month), years, and up to four rising numbers
     * before a unit of time ("the last 7, 14, 30 and 60 days").
     */
    public static String longNumber(String text) {
        String undated = withoutTypedDates(text);
        // Beside a typed date few other figures pass, or the date could hold the first pairs of a phone number.
        int most = undated.equals(text) ? LONG_NUMBER : 4;
        List<String> words = wordsOf(undated);
        dropDayCounts(words);
        List<String> loose = new ArrayList<>();
        int looseDigits = 0;
        int i = 0;
        while (i < words.size()) {
            if (digits(words.get(i)) < 0) {
                i++;
                continue;
            }
            int end = i;
            int total = 0;
            while (end < words.size() && digits(words.get(end)) >= 0) {
                total += digits(words.get(end));
                end++;
            }
            List<String> run = words.subList(i, end);
            boolean besideMonth =
                    (i > 0 && isMonth(words.get(i - 1))) || (end < words.size() && isMonth(words.get(end)));
            i = end;
            if (isDate(run, besideMonth)) {
                continue;
            }
            String shown = String.join(" ", run);
            boolean grouped = total >= 6 && run.size() > 1 && run.stream().anyMatch(w -> w.matches("[0-9]{3}"));
            if (total >= most
                    || grouped
                    || run.stream().anyMatch(w -> w.matches("0[0-9]*") || (w.matches("[0-9]{4,}") && !isYear(w)))) {
                return shown;
            }
            loose.add(shown);
            looseDigits += total;
        }
        return looseDigits >= most ? String.join(" ", loose) : null;
    }

    /** The word that stands where a typed date was: no number, so the numbers on both sides of it stay apart. */
    private static final String DATE_WAS_HERE = " date ";

    /**
     * The text without one or two typed dates of the same shape ("between 01/12/26 and 15/12/26"). Three, two of different
     * shapes, or one beside another number are left in, to be counted: pairs of a phone number could be written so.
     */
    private static String withoutTypedDates(String text) {
        List<Boolean> withYear = new ArrayList<>();
        Matcher m = TYPED_DATE.matcher(text);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            int a = Integer.parseInt(m.group(1));
            int b = Integer.parseInt(m.group(3));
            boolean real = a >= 1 && b >= 1 && Math.min(a, b) <= 12 && Math.max(a, b) <= 31;
            List<String> before = wordsOf(text.substring(0, m.start()));
            List<String> after = wordsOf(text.substring(m.end()));
            boolean alone = (before.isEmpty() || digits(before.getLast()) < 0)
                    && (after.isEmpty() || digits(after.getFirst()) < 0);
            if (!real || !alone) {
                return text;
            }
            withYear.add(m.group(4) != null);
            m.appendReplacement(out, DATE_WAS_HERE);
        }
        m.appendTail(out);
        return withYear.size() <= 2 && withYear.stream().distinct().count() <= 1 ? out.toString() : text;
    }

    /** Takes out up to four numbers that rise and stand before a unit of time, at most eight digits in the question. */
    private static void dropDayCounts(List<String> words) {
        List<Integer> at = new ArrayList<>();
        List<Integer> waiting = new ArrayList<>();
        for (int i = 0; i < words.size(); i++) {
            String lower = words.get(i).toLowerCase(Locale.ROOT);
            if (lower.matches("[1-9][0-9]{0,2}")) {
                waiting.add(i);
            } else if (TIME_UNITS.contains(lower)) {
                at.addAll(waiting);
                waiting.clear();
            } else if (!Set.of("and", "or", "to").contains(lower)) {
                waiting.clear();
            }
        }
        int digits = at.stream().mapToInt(i -> words.get(i).length()).sum();
        boolean rising = true;
        for (int i = 1; i < at.size(); i++) {
            rising &= Integer.parseInt(words.get(at.get(i))) > Integer.parseInt(words.get(at.get(i - 1)));
        }
        if (rising && at.size() <= 4 && digits <= 8) {
            at.forEach(i -> words.set(i, "days"));
        }
    }

    /** The digits a word adds to a number read aloud, or -1 for a word that is no number. */
    private static int digits(String word) {
        return word.matches("[0-9]+") ? word.length() : SPOKEN.getOrDefault(word.toLowerCase(Locale.ROOT), -1);
    }

    private static boolean isMonth(String word) {
        return MONTHS.contains(word.toLowerCase(Locale.ROOT));
    }

    public static boolean isYear(String word) {
        return YEAR.matcher(word).matches();
    }

    /** A day and month with or without a year, in either order, a year, two years, or a day beside the month's name. */
    private static boolean isDate(List<String> run, boolean besideMonth) {
        List<String> small = run.stream().filter(w -> !isYear(w)).toList();
        int years = run.size() - small.size();
        if (small.isEmpty()) {
            return years <= 2;
        }
        if (!small.stream()
                .allMatch(w -> w.matches("[0-9]{1,2}") && Integer.parseInt(w) >= 1 && Integer.parseInt(w) <= 31)) {
            return false;
        }
        if (years == 1) {
            boolean outside = isYear(run.getFirst()) || isYear(run.getLast());
            return outside
                    && (small.size() == 1 && besideMonth
                            || small.size() == 2 && small.stream().anyMatch(w -> Integer.parseInt(w) <= 12));
        }
        return years == 0 && small.size() == 1 && besideMonth;
    }
}
