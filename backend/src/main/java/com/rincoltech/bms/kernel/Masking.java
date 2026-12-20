package com.rincoltech.bms.kernel;

/** Masks personal identifiers to their last 4 characters (chapter 7 section 7.5, FR-AUD-05). */
public final class Masking {

    private Masking() {}

    public static String lastFour(String value) {
        if (value == null) {
            return null;
        }
        if (value.length() <= 4) {
            return "*".repeat(value.length());
        }
        return "*".repeat(value.length() - 4) + value.substring(value.length() - 4);
    }

    /**
     * A search as it may be stored or printed (issue #1243 slice 3a, review of #1309): a name is kept, and what could be a
     * phone number, an ID or a reference is masked. Every word holding a digit keeps at most its last four characters, and a
     * word of four characters or fewer is starred whole (review of #1323: "LN12" is not stored as typed); when the words
     * holding digits hold four digits or more between them (a phone typed in groups, "0772 123 456"), each is starred and
     * only the last keeps its last four. A search for a member by phone or national ID never reaches an audit row, a run's
     * parameters or a file in full.
     */
    public static String search(String text) {
        if (text == null) {
            return null;
        }
        String[] words = text.strip().split("\\s+");
        long digits = text.chars().filter(Character::isDigit).count();
        int last = -1;
        for (int i = 0; i < words.length; i++) {
            if (hasDigit(words[i])) {
                last = i;
            }
        }
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < words.length; i++) {
            String word = words[i];
            if (word.isEmpty()) {
                continue;
            }
            String shown = word;
            if (hasDigit(word)) {
                shown = digits >= 4 && i != last ? "*".repeat(word.length()) : lastFour(word);
            }
            out.append(out.isEmpty() ? "" : " ").append(shown);
        }
        return out.toString();
    }

    private static boolean hasDigit(String word) {
        return word.chars().anyMatch(Character::isDigit);
    }
}
