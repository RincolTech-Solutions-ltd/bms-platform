package com.rincoltech.bms.lending.advisor.internal;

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
 * Makes a typed question fit to leave (ADR-216 decision 4). What goes out holds nothing but words of our own list of everyday
 * words, codes, and short numbers or amounts:
 *
 * <ul>
 *   <li>a name of the business's own (a member, a member of staff, a branch) or a loan number becomes its code, matched here
 *       first, also when it is a little misspelt; when it fits several, the person chooses and nothing is sent;
 *   <li>a misspelt everyday word goes as the word it is nearest to, never as it was typed;
 *   <li>any other word becomes {@value #UNKNOWN}, since it may be somebody's name; the person alone is told which;
 *   <li>phone numbers, ID numbers, emails and long numbers are taken out.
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

    /** A name that fits several: the person chooses. */
    record Choice(String word, List<Candidate> candidates) {}

    /**
     * @param sent the question as it may leave; null when there is a choice to make or the language is not one we read
     * @param unknown the words left out, for the person alone
     * @param foreign most of the words are none we know: most likely another language
     */
    record Cleaned(String sent, Choice choice, List<String> unknown, boolean foreign) {

        @Override
        public String toString() {
            return "Cleaned[choice=" + (choice != null) + ", unknown=" + unknown.size() + "]";
        }
    }

    private static final Set<String> EVERYDAY = words("/ask/everyday-words.txt");
    private static final Set<String> GIVEN_NAMES = words("/ask/given-names.txt");
    private static final Map<String, List<String>> BY_LENGTH_AND_FIRST = near();

    /** How people shorten words on a phone. */
    private static final Map<String, String> SHORT = short_("""
            hw how|wat what|wats what is|whats what is|whos who is|hows how is|wen when|wer where|wher where|y why|u you|ur your|yr year
            pple people|ppl people|plz please|pls please|biz business|abt about|nw now|coz because|bcoz because|cuz because|cos because
            hav have|gud good|mch much|mny many|wch which|tmrw tomorrow|tmr tomorrow|tomoro tomorrow|2day today|2moro tomorrow
            mth month|mnth month|wk week|yest yesterday|amt amount|bal balance|cust customer|custs customers|custmers customers
            pymt payment|pymts payments|im i am|ive i have|id i would|dont do not|doesnt does not|didnt did not|havent have not
            hasnt has not|isnt is not|arent are not|cant cannot|wont will not|gimme give me|wanna want to|gonna going to|thx thanks
            defoulters defaulters|payed paid|payd paid|mo more|hv have|r are|n and|d the|dis this|dat that|de the|da the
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

    private static final String SEP = "[\\s\\p{Z}./_\\-()]";
    private static final Pattern FORMAT_CHARS = Pattern.compile("[\\p{Cf}\\u00AD\\u200B-\\u200F\\u2060\\uFEFF]");
    private static final Pattern EMAIL = Pattern.compile("[\\p{L}0-9._%+\\-]+@[\\p{L}0-9.\\-]+");
    private static final Pattern LINK = Pattern.compile("(?i)\\b(?:https?://|www\\.)\\S+");
    private static final Pattern ID_NUMBER = Pattern.compile("(?i)(?<![\\p{L}0-9])C[MF][A-Z0-9]{10,14}(?![\\p{L}0-9])");
    private static final Pattern PHONE = Pattern.compile("(?<!\\d)(?:\\+?256|0)" + SEP + "*[2-7](?:" + SEP
            + "*\\d){8}(?!\\d)|(?<![\\d,])7\\d{8}(?!\\d)|\\+\\d(?:" + SEP + "*\\d){7,14}(?!\\d)");
    private static final Pattern PLAIN_NUMBER = Pattern.compile("(?<![\\d,.])\\d{4,}(?![\\d,]*\\d)");
    private static final Pattern LONG_NUMBER = Pattern.compile("\\d(?:[\\s,.\\-/]?\\d){9,}");
    private static final Pattern TOKEN = Pattern.compile(
            "[\\p{L}\\p{M}][\\p{L}\\p{M}']*|\\d+(?:,\\d{3})*(?:\\.\\d+)?[a-zA-Z]*|\\[number taken out\\]|[?.!,%:;]");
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

    private static Map<String, List<String>> near() {
        return EVERYDAY.stream()
                .filter(w -> w.length() >= 4)
                .sorted()
                .collect(Collectors.groupingBy(w -> w.substring(0, 1)));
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

    /** One word of the question, or an end mark. */
    private record Piece(String text, String lower, boolean first) {}

    /**
     * @param codes the conversation's codes, which a name found here is added to
     * @param chosen what the person chose for a word that fitted several, lower case word to id
     */
    static Cleaned clean(String raw, Directory directory, AskCodes codes, Map<String, UUID> chosen) {
        String s = normalise(raw);
        s = LINK.matcher(s).replaceAll(" ");
        s = EMAIL.matcher(s).replaceAll(" " + TAKEN_OUT + " ");
        // A loan number is the business's own code, which often looks like one of the shapes below.
        Map<String, UUID> loanNumbers = new HashMap<>();
        directory.loanNumbers().forEach((no, member) -> loanNumbers.put(no.toLowerCase(Locale.ROOT), member));
        List<String> loans = new ArrayList<>();
        StringBuilder kept = new StringBuilder();
        for (String word : s.split("(?<=\\s)|(?=\\s)")) {
            String bare = word.replaceAll("^[^\\p{L}0-9]+|[^\\p{L}0-9]+$", "");
            UUID member = bare.length() < 3 ? null : loanNumbers.get(bare.toLowerCase(Locale.ROOT));
            if (member != null && bare.chars().anyMatch(Character::isDigit)) {
                loans.add(codes.of('M', member) + "'s loan");
                kept.append(" \u0001").append(loans.size() - 1).append("\u0001 ");
            } else {
                kept.append(word);
            }
        }
        StringBuilder out = new StringBuilder();
        List<String> unknown = new ArrayList<>();
        int words = 0;
        int strange = 0;
        String[] parts = kept.toString().split("\u0001");
        for (int i = 0; i < parts.length; i++) {
            if (i % 2 == 1) {
                out.append(' ').append(loans.get(Integer.parseInt(parts[i])));
                continue;
            }
            String t = ID_NUMBER.matcher(parts[i]).replaceAll(" " + TAKEN_OUT + " ");
            t = PHONE.matcher(t).replaceAll(" " + TAKEN_OUT + " ");
            t = LONG_NUMBER.matcher(t).replaceAll(" " + TAKEN_OUT + " ");
            t = PLAIN_NUMBER
                    .matcher(t)
                    .replaceAll(m -> m.group().matches("20[0-9]{2}") ? m.group() : grouped(m.group()));
            List<Piece> pieces = pieces(t);
            Names names = new Names(directory);
            for (int p = 0; p < pieces.size(); ) {
                Piece piece = pieces.get(p);
                if (!Character.isLetter(piece.lower().codePointAt(0))) {
                    boolean plain = piece.text().equals(TAKEN_OUT)
                            || AMOUNT.matcher(piece.text()).matches()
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
                    List<Candidate> fits = run.fits();
                    UUID pick = chosen.get(said);
                    if (pick != null) {
                        fits = fits.stream().filter(c -> c.id().equals(pick)).toList();
                    }
                    if (fits.size() != 1) {
                        return new Cleaned(null, new Choice(said, run.fits()), List.of(), false);
                    }
                    Candidate c = fits.getFirst();
                    out.append(' ').append(codes.of(c.kind(), c.id()));
                    p += run.length();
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
                }
                p++;
            }
        }
        boolean foreign = strange >= 2 && strange * 2 >= words;
        String sent = out.toString().replaceAll("\\s+", " ").strip();
        return new Cleaned(foreign ? null : sent, null, List.copyOf(unknown), foreign);
    }

    private static List<Piece> pieces(String text) {
        List<Piece> out = new ArrayList<>();
        Matcher m = TOKEN.matcher(text);
        boolean first = true;
        while (m.find()) {
            String word = m.group();
            // "Akello's" is Akello; "borrowers'" is borrowers.
            String bare = word.replaceAll("'(?:s|S)?$", "");
            out.add(new Piece(
                    bare.isEmpty() ? word : bare, bare.replace("'", "").toLowerCase(Locale.ROOT), first));
            first = word.matches("[?.!:;]");
        }
        out.removeIf(p -> p.lower().isEmpty());
        return out;
    }

    /** The everyday word a typed one is, or is nearest to; null when it may be a name. */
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
        for (String e : BY_LENGTH_AND_FIRST.getOrDefault(w.substring(0, 1), List.of())) {
            if (Math.abs(e.length() - w.length()) <= allowed) {
                int d = distance(w, e, least);
                if (d < least || (d == least && best != null && LENDING.contains(e) && !LENDING.contains(best))) {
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

    /** Preferred when a misspelling is as near to one word as to another. */
    private static final Set<String> LENDING = Set.of(
            "loan",
            "loans",
            "late",
            "paid",
            "pays",
            "owes",
            "owed",
            "owing",
            "money",
            "month",
            "months",
            "week",
            "weeks",
            "borrower",
            "borrowers",
            "customer",
            "customers",
            "officer",
            "officers",
            "branch",
            "branches",
            "business",
            "income",
            "expenses",
            "savings",
            "investors",
            "today",
            "tomorrow",
            "yesterday",
            "collect",
            "collected",
            "payment",
            "payments",
            "profit",
            "balance",
            "overdue",
            "defaulters",
            "doing",
            "which",
            "should",
            "much",
            "many",
            "most",
            "worst",
            "best",
            "everyone",
            "people",
            "lend",
            "lent",
            "call",
            "calls",
            "arrears",
            "interest",
            "whose",
            "this",
            "last",
            "next");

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
