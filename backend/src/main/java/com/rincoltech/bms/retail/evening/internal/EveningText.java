package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.retail.evening.internal.EveningApi.Report;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.TextStyle;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.stream.Collectors;

/**
 * The words and number forms of the evening report (issue #1144, ADR-170), one place for the picture, the AI figures and the
 * WhatsApp caption, so all three write a figure the same way: money as {@code UGX 125,000} (currency first, no decimals,
 * ADR-004 integer minor units of a currency with none), a change as {@code 12% more} or {@code 40% less} against a stated day,
 * a date in full words.
 */
final class EveningText {

    private static final DateTimeFormatter LONG = DateTimeFormatter.ofPattern("EEEE d MMMM yyyy", Locale.ENGLISH);
    private static final DateTimeFormatter SHORT = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH);

    /** The most price lists the message names; a business has one, Wholesale, as a rule. */
    static final int LISTS = 3;

    private EveningText() {}

    /** {@code UGX 125,000}; a negative is {@code -UGX 5,000}, with the minus sign, never colour alone. */
    static String money(String currency, long minor) {
        String digits = String.format(Locale.ENGLISH, "%,d", Math.abs(minor));
        return (minor < 0 ? "-" : "") + currency + " " + digits;
    }

    /** The amount alone, {@code 125,000}, for a column whose heading names the currency. */
    static String amount(long minor) {
        return String.format(Locale.ENGLISH, "%,d", minor);
    }

    static String longDate(LocalDate date) {
        return LONG.format(date);
    }

    static String shortDate(LocalDate date) {
        return SHORT.format(date);
    }

    static String weekday(LocalDate date) {
        return date.getDayOfWeek().getDisplayName(TextStyle.FULL, Locale.ENGLISH);
    }

    /**
     * {@code now} against {@code then} in words: {@code 12% more}, {@code 40% less} or {@code the same}, the percentage rounded
     * half up; null when {@code then} is not above zero, since a change from nothing has no percentage.
     */
    static String change(long now, long then) {
        Integer pct = percent(now, then);
        if (pct == null) {
            return null;
        }
        if (pct == 0) {
            return "the same";
        }
        return Math.abs(pct) + (pct > 0 ? "% more" : "% less");
    }

    /** The change in whole percent, or null when {@code then} is not above zero. */
    static Integer percent(long now, long then) {
        if (then <= 0) {
            return null;
        }
        return BigDecimal.valueOf(now - then)
                .multiply(BigDecimal.valueOf(100))
                .divide(BigDecimal.valueOf(then), 0, RoundingMode.HALF_UP)
                .intValueExact();
    }

    static String plural(long n, String one, String many) {
        return n + " " + (n == 1 ? one : many);
    }

    /**
     * The WhatsApp caption that goes with the picture: the business and the day, every shop's sales and profit in one line,
     * what to look at, and where to see more. Plain text, figures as the picture writes them.
     */
    static String caption(Report r) {
        return caption(r, null);
    }

    /** The caption; {@code lateFrom}, when set, is the owner's time the report missed, said on the first line. */
    static String caption(Report r, java.time.LocalTime lateFrom) {
        return caption(r, lateFrom, null, 0);
    }

    /**
     * The caption with the report's link (issue #1307, ADR-204), when one was made: it opens this day in the app, for the owner
     * only, where it can be saved as Excel or PDF, and stops working after {@code days} days.
     */
    static String caption(Report r, java.time.LocalTime lateFrom, String link, int days) {
        List<String> lines = new ArrayList<>();
        if (lateFrom != null) {
            lines.add(String.format(
                    Locale.ENGLISH,
                    "Sent late: BMS was not running at %02d:%02d.",
                    lateFrom.getHour(),
                    lateFrom.getMinute()));
        }
        lines.add(r.businessName() + ": evening report for " + longDate(r.businessDate()));
        lines.add("Sales " + money(r.currency(), r.total().salesMinor()) + ", profit "
                + money(r.currency(), r.total().profitMinor()) + ".");
        if (!r.soldAtLists().isEmpty()) {
            // Issue #1817: one short line, only on a day with sales at a price list.
            lines.add(r.soldAtLists().stream()
                            .limit(LISTS)
                            .map(l -> l.name() + " sales " + money(r.currency(), l.salesMinor()))
                            .collect(Collectors.joining(", "))
                    + ".");
        }
        if (!r.aiLines().isEmpty()) {
            lines.add("");
            lines.add("What to look at:");
            lines.addAll(r.aiLines());
        }
        lines.add("");
        lines.add("Each shop's detail is in the PDF. Open Evening report in BMS for any other day.");
        if (link != null) {
            lines.add("");
            lines.add("Open this report in BMS, to save it as Excel or PDF (for the owner, works for "
                    + plural(days, "day", "days") + "):");
            lines.add(link);
        }
        return String.join("\n", lines);
    }
}
