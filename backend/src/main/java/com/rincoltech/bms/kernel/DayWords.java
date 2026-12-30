package com.rincoltech.bms.kernel;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

/**
 * A day in the words a person reads, {@code 29 Dec 2026} (issue #1774, docs/ui-rules.md rule 8): for every sentence the server
 * writes, on a screen, in a message or on paper. A {@link LocalDate} joined to a text as it is reads 2026-12-29, which is for
 * machines: a field of the API, a file name, an audit entry.
 */
public final class DayWords {

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);
    private static final DateTimeFormatter MOMENT =
            DateTimeFormatter.ofPattern("d MMM yyyy HH:mm 'UTC'", Locale.ENGLISH);

    private DayWords() {}

    /** The day as {@code 29 Dec 2026}. */
    public static String of(LocalDate day) {
        return day.format(DAY);
    }

    /** The moment as {@code 29 Dec 2026 14:05 UTC}, for a message whose reader's own zone is not known. */
    public static String utc(Instant at) {
        return MOMENT.format(at.atOffset(ZoneOffset.UTC));
    }
}
