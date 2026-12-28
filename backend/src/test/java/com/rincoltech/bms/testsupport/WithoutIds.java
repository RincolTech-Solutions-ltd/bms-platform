package com.rincoltech.bms.testsupport;

import java.util.regex.Pattern;

/**
 * A text with the ids and times taken out, for a test that a short number is not in it (issue #1644): the random id of a
 * batch or a request can hold "12345", and a time any four digits. What a person typed or is owed stays.
 */
public final class WithoutIds {

    private static final Pattern GENERATED = Pattern.compile(
            // A UUID, and the same or a longer one without its dashes (a request id, a hash).
            "(?i)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?<![0-9a-z])[0-9a-f]{32,}(?![0-9a-z])"
                    // 2026-10-15T20:59:59.123456Z, also as PostgreSQL writes it.
                    + "|\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}(?::?\\d{2})?)?");

    private WithoutIds() {}

    public static String in(String text) {
        return GENERATED.matcher(text).replaceAll("<generated>");
    }
}
