package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.retail.catalogue.CatalogueNames;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The free naming checks (issue #1207 slice 1, ADR-186, FR-RET-130), with no AI. The PWA has the same rules in
 * {@code naming-rules.ts}; both are tested against {@code fixtures/retail/naming-1207.json}. They find a category or
 * item the business already has under another spelling (case, plural, punctuation, a few letters; never when the
 * numbers differ), tidy shouting capitals with brand and model codes kept, and write a unit after a number in its short
 * form. A result is only ever offered; nothing here changes a name.
 */
final class NamingRules {

    /** Short codes that stay in capitals whatever their length: "HDMI Cable" is never "Hdmi Cable". */
    private static final Set<String> KEPT_CODES = Set.of(
            "AC", "AM", "ATM", "AUX", "CCTV", "CPU", "DC", "DSTV", "DVD", "FM", "GPS", "GSM", "HD", "HDD", "HDMI",
            "LCD", "LED", "OLED", "PVC", "QLED", "RAM", "RCA", "ROM", "SIM", "SSD", "TV", "UHD", "UPS", "USB", "VCD",
            "WIFI", "XL", "XXL");

    /** A unit word after a number and its short standard form; only these change. */
    private static final Map<Pattern, String> UNIT_WORDS = Map.of(
            Pattern.compile("(?i)(?:watts?|wts?)"),
            "W",
            Pattern.compile("(?i)(?:litres?|liters?|ltrs?|lts?)"),
            "L",
            Pattern.compile("(?i)(?:millilitres?|milliliters?|mls)"),
            "ml",
            Pattern.compile("(?i)(?:metres?|meters?|mtrs?)"),
            "m",
            Pattern.compile("(?i)(?:kgs|kilos?|kilograms?)"),
            "kg",
            Pattern.compile("(?i)(?:grams?|gms?)"),
            "g",
            Pattern.compile("(?i)volts?"),
            "V");

    private static final Pattern UNIT_AFTER_NUMBER = Pattern.compile("(\\d+(?:[.,]\\d+)?)\\s*([A-Za-z]+)\\b");
    private static final Pattern NUMBER = Pattern.compile("\\d+(?:[.,]\\d+)?");
    private static final Pattern LETTERS_ONLY = Pattern.compile("[\\p{L}']+");

    /** How a name compares with one the business has. */
    enum Likeness {
        SAME,
        RELATED
    }

    private NamingRules() {}

    /** "5 Wts" is "5 W", "1.75 litres" is "1.75 L"; a unit already short, or a word with no number before it, stays. */
    static String normaliseUnits(String name) {
        Matcher m = UNIT_AFTER_NUMBER.matcher(name);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            String word = m.group(2);
            String shortForm = UNIT_WORDS.entrySet().stream()
                    .filter(e -> e.getKey().matcher(word).matches())
                    .map(Map.Entry::getValue)
                    .findFirst()
                    .orElse(null);
            String replaced = shortForm == null || shortForm.equals(word) ? m.group() : m.group(1) + " " + shortForm;
            m.appendReplacement(out, Matcher.quoteReplacement(replaced));
        }
        m.appendTail(out);
        return out.toString();
    }

    /** A word of four letters or more all in capitals takes one capital; codes ("S&L", "T102", "DDS", "HDMI") stay. */
    static String tidyCapitals(String name) {
        String[] parts = name.split("(?<=\\s)|(?=\\s)");
        StringBuilder out = new StringBuilder();
        for (String w : parts) {
            out.append(shouting(w) ? w.charAt(0) + w.substring(1).toLowerCase(Locale.ROOT) : w);
        }
        return out.toString();
    }

    private static boolean shouting(String w) {
        if (!LETTERS_ONLY.matcher(w).matches() || KEPT_CODES.contains(w)) {
            return false;
        }
        int[] letters = w.codePoints().filter(Character::isLetter).toArray();
        return letters.length >= 4 && Arrays.stream(letters).allMatch(Character::isUpperCase);
    }

    /** The name as Use '...'? offers it: units, then capitals, then the one display style. */
    static String tidy(String name) {
        return CatalogueNames.display(tidyCapitals(normaliseUnits(name)));
    }

    /** The tidy name when it differs from what saving the typed name would store anyway, else null. */
    static String suggestion(String name) {
        if (name == null || name.isBlank()) {
            return null;
        }
        String tidy = tidy(name);
        return tidy.equals(CatalogueNames.display(name)) ? null : tidy;
    }

    /** Lower case, accents and punctuation gone ("BENDER'S" is "bender"), each word singular. */
    static List<String> words(String name) {
        String s = Normalizer.normalize(name, Normalizer.Form.NFKD)
                .replaceAll("\\p{M}", "")
                .toLowerCase(Locale.ROOT)
                .replace("'", "")
                .replaceAll("[^\\p{L}\\p{N}]+", " ")
                .trim();
        List<String> out = new ArrayList<>();
        for (String w : s.split(" ")) {
            if (!w.isEmpty()) {
                out.add(singular(w));
            }
        }
        return out;
    }

    private static String singular(String w) {
        if (w.length() > 4 && w.endsWith("ies")) {
            return w.substring(0, w.length() - 3) + "y";
        }
        if (w.matches(".*(ch|sh|x|z|ss)es")) {
            return w.substring(0, w.length() - 2);
        }
        if (w.length() > 3 && w.endsWith("s") && !w.endsWith("ss") && Character.isLetter(w.charAt(w.length() - 2))) {
            return w.substring(0, w.length() - 1);
        }
        return w;
    }

    private static String numbers(String name) {
        List<String> found = new ArrayList<>();
        Matcher m = NUMBER.matcher(name);
        while (m.find()) {
            found.add(m.group());
        }
        return String.join(" ", found);
    }

    /**
     * Letters a misspelling swaps without making another word: drier and dryer, organiser and organizer, licence and
     * license.
     */
    private static final Set<String> SWAPS = Set.of("iy", "yi", "sz", "zs", "cs", "sc");

    /**
     * One word misspelt rather than two words: the same, or a few letters apart (the #352 allowance) with the same
     * first letter, every changed letter after the second, and each changed letter one of {@link #SWAPS}. Letters added
     * or left out are allowed after the first ("Bender" is "Blender", "Intel" is "Itel"); a changed letter is not
     * ("Shirts" and "Skirts", "Cables" and "Tables", "Bulbs" and "Bulls" are two things).
     */
    static boolean closeWord(String a, String b) {
        if (a.equals(b)) {
            return true;
        }
        if (a.isEmpty() || b.isEmpty() || a.charAt(0) != b.charAt(0)) {
            return false;
        }
        // Letters added at the end make another word, once plurals are gone: Cloth and Clothes (clothe), Plan and
        // Plane.
        if (a.startsWith(b) || b.startsWith(a)) {
            return false;
        }
        if (CatalogueService.editDistance(a, b) > CatalogueService.allowedDistance(a, b)) {
            return false;
        }
        int[][] d = new int[a.length() + 1][b.length() + 1];
        for (int i = 0; i <= a.length(); i++) {
            d[i][0] = i;
        }
        for (int j = 0; j <= b.length(); j++) {
            d[0][j] = j;
        }
        for (int i = 1; i <= a.length(); i++) {
            for (int j = 1; j <= b.length(); j++) {
                int change = d[i - 1][j - 1] + (a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1);
                d[i][j] = Math.min(change, Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1));
            }
        }
        int i = a.length();
        int j = b.length();
        while (i > 0 && j > 0) {
            boolean same = a.charAt(i - 1) == b.charAt(j - 1);
            if (d[i][j] == d[i - 1][j - 1] + (same ? 0 : 1)) {
                if (!same && (i - 1 < 2 || !SWAPS.contains("" + a.charAt(i - 1) + b.charAt(j - 1)))) {
                    return false;
                }
                i--;
                j--;
            } else if (d[i][j] == d[i - 1][j] + 1) {
                i--;
            } else {
                j--;
            }
        }
        return true;
    }

    /**
     * {@code SAME}: one thing twice: the same letters once spaces, punctuation and plurals are gone ("Flat Irons" is
     * "FLATIRONS"), or the same words, each the same or one word misspelt ({@link #closeWord}), a few letters apart in
     * all. {@code RELATED}: every word of the shorter name is in the longer one, a word misspelt at most, and the
     * longer one ends in one of them (Panda Blender is a blender; Phone Covers is not a phone). Null otherwise, and
     * always when the numbers in the two names differ.
     */
    static Likeness likeness(String typed, String existing) {
        if (!numbers(typed).equals(numbers(existing))) {
            return null;
        }
        List<String> a = words(typed);
        List<String> b = words(existing);
        if (a.isEmpty() || b.isEmpty()) {
            return null;
        }
        String joinedA = String.join("", a);
        String joinedB = String.join("", b);
        if (joinedA.equals(joinedB)) {
            return Likeness.SAME;
        }
        if (a.size() == b.size()) {
            boolean each = true;
            for (int k = 0; k < a.size() && each; k++) {
                each = closeWord(a.get(k), b.get(k));
            }
            return each
                            && CatalogueService.editDistance(joinedA, joinedB)
                                    <= CatalogueService.allowedDistance(joinedA, joinedB)
                    ? Likeness.SAME
                    : null;
        }
        List<String> shorter = a.size() < b.size() ? a : b;
        List<String> longer = a.size() < b.size() ? b : a;
        String head = longer.get(longer.size() - 1);
        boolean every = shorter.stream().allMatch(w -> longer.stream().anyMatch(l -> closeWord(w, l)));
        return every && shorter.stream().anyMatch(w -> closeWord(w, head)) ? Likeness.RELATED : null;
    }
}
