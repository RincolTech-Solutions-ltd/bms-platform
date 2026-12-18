package com.rincoltech.bms.lending.watch.internal;

import com.rincoltech.bms.kernel.Money;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Locale;

/**
 * The plain words of the findings: amounts as {@code UGX 1,250,000} (the one display form, {@link Money#display}), days
 * as {@code 12 Dec}, months as {@code Aug 2026}, counts with their noun, whole percentages. No dash anywhere.
 */
final class Words {

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM", Locale.UK);
    private static final DateTimeFormatter MONTH = DateTimeFormatter.ofPattern("MMM yyyy", Locale.UK);

    private Words() {}

    static String money(long minor, String currency) {
        return Money.display(minor, currency);
    }

    static String day(LocalDate date) {
        // Locale.UK writes September as Sept; the app writes Sep everywhere.
        return DAY.format(date).replace("Sept", "Sep");
    }

    static String month(LocalDate date) {
        return MONTH.format(date).replace("Sept", "Sep");
    }

    /** {@code 1 loan}, {@code 3 loans}. */
    static String count(long n, String one, String many) {
        return n + " " + (n == 1 ? one : many);
    }

    /** {@code part} of {@code whole} as a whole percentage, rounded half up; 0 when the whole is 0. */
    static long percent(long part, long whole) {
        if (whole <= 0) {
            return 0;
        }
        return (part * 200 + whole) / (whole * 2);
    }

    /** How late an instalment was paid, in words: {@code on time}, {@code 1 day late}, {@code 5 days late}. */
    static String late(long days) {
        return days <= 0 ? "on time" : count(days, "day late", "days late");
    }

    /** {@code a}, {@code a and b}, {@code a, b and c}. */
    static String list(List<String> parts) {
        if (parts.isEmpty()) {
            return "";
        }
        if (parts.size() == 1) {
            return parts.get(0);
        }
        return String.join(", ", parts.subList(0, parts.size() - 1)) + " and " + parts.get(parts.size() - 1);
    }
}
